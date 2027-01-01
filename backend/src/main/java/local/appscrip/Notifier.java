package local.appscrip;

import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.Map;
import java.util.function.LongSupplier;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
class Notifier {
    private static final int DEFAULT_FAILURE_THRESHOLD = 3;
    private static final long DEFAULT_COOLDOWN_MS = 15_000L;

    private final ObjectMapper json;
    private final String webhookUrl;
    private final String webhookSecret;
    private final HttpClient client;
    private final int failureThreshold;
    private final long cooldownMs;
    private final LongSupplier clock;

    private int consecutiveFailures;
    private long openUntilMs;
    private boolean halfOpenInFlight;

    @Autowired
    Notifier(ObjectMapper json,
             @Value("${ops.webhook.url:}") String webhookUrl,
             @Value("${ops.webhook.secret:}") String webhookSecret) {
        this(json,webhookUrl,webhookSecret,DEFAULT_FAILURE_THRESHOLD,DEFAULT_COOLDOWN_MS,System::currentTimeMillis);
    }

    Notifier(ObjectMapper json,String webhookUrl,String webhookSecret,int failureThreshold,long cooldownMs,LongSupplier clock) {
        this.json=json;
        this.webhookUrl=webhookUrl==null?"":webhookUrl.trim();
        this.webhookSecret=webhookSecret==null?"":webhookSecret.trim();
        this.failureThreshold=Math.max(1,failureThreshold);
        this.cooldownMs=Math.max(1,cooldownMs);
        this.clock=clock;
        if(!this.webhookUrl.isEmpty()){
            URI uri=URI.create(this.webhookUrl);
            String scheme=uri.getScheme();
            if(scheme==null || (!scheme.equalsIgnoreCase("http") && !scheme.equalsIgnoreCase("https")) || uri.getHost()==null){
                throw new IllegalStateException("OPS_WEBHOOK_URL must be a valid http or https URL.");
            }
        }
        this.client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    }

    boolean webhookEnabled(){return !webhookUrl.isEmpty();}

    synchronized boolean isCircuitOpen(){
        return openUntilMs>0 && clock.getAsLong()<openUntilMs;
    }

    private synchronized boolean tryAcquirePermit(){
        long now=clock.getAsLong();
        if(openUntilMs==0)return true;
        if(now<openUntilMs)return false;
        if(halfOpenInFlight)return false;
        halfOpenInFlight=true;
        return true;
    }

    private synchronized void recordSuccess(){
        consecutiveFailures=0;
        openUntilMs=0;
        halfOpenInFlight=false;
    }

    private synchronized void recordFailure(){
        consecutiveFailures++;
        halfOpenInFlight=false;
        if(consecutiveFailures>=failureThreshold){
            openUntilMs=clock.getAsLong()+cooldownMs;
        }
    }

    record DeliveryResult(boolean delivered,String error){}

    /**
     * Sends an outbound alert webhook with {@code Idempotency-Key: incident-{id}}.
     * Delivery is at-least-once across process crashes between HTTP 200 and DB commit,
     * so receivers should deduplicate on the Idempotency-Key header.
     */
    DeliveryResult sendWebhook(long incident,String recipient,long sentAt){
        if(!tryAcquirePermit()){
            return new DeliveryResult(false,"Webhook circuit open; cooling down");
        }
        try{
            String payload=json.writeValueAsString(Map.of(
                "incidentId",incident,
                "recipient",recipient,
                "sentAt",sentAt,
                "idempotencyKey","incident-"+incident
            ));
            var builder=HttpRequest.newBuilder(URI.create(webhookUrl))
                .timeout(Duration.ofSeconds(3))
                .header("Content-Type","application/json")
                .header("Idempotency-Key","incident-"+incident)
                .POST(HttpRequest.BodyPublishers.ofString(payload));
            if(!webhookSecret.isEmpty())builder.header("X-Webhook-Secret",webhookSecret);
            var response=client.send(builder.build(),HttpResponse.BodyHandlers.discarding());
            int status=response.statusCode();
            if(status>=200 && status<300){
                recordSuccess();
                return new DeliveryResult(true,null);
            }
            recordFailure();
            return new DeliveryResult(false,"Webhook returned HTTP "+status);
        }catch(Exception ex){
            recordFailure();
            return new DeliveryResult(false,"Webhook error ("+ex.getClass().getSimpleName()+")");
        }
    }
}
