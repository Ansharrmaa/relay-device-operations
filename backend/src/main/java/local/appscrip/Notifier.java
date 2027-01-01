package local.appscrip;

import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.Map;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
class Notifier {
    private final ObjectMapper json;
    private final String webhookUrl;
    private final String webhookSecret;
    private final HttpClient client;

    Notifier(ObjectMapper json,
             @Value("${ops.webhook.url:}") String webhookUrl,
             @Value("${ops.webhook.secret:}") String webhookSecret) {
        this.json=json;
        this.webhookUrl=webhookUrl==null?"":webhookUrl.trim();
        this.webhookSecret=webhookSecret==null?"":webhookSecret.trim();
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

    record DeliveryResult(boolean delivered,String error){}

    DeliveryResult sendWebhook(long incident,String recipient,long sentAt){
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
            if(status>=200 && status<300)return new DeliveryResult(true,null);
            return new DeliveryResult(false,"Webhook returned HTTP "+status);
        }catch(Exception ex){
            return new DeliveryResult(false,"Webhook error ("+ex.getClass().getSimpleName()+")");
        }
    }
}
