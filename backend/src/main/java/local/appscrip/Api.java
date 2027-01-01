package local.appscrip;

import java.util.*;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.concurrent.*;
import java.io.IOException;
import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;
import java.security.Principal;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

@RestController
@RequestMapping("/api/v1")
public class Api {
    private static final Logger log = LoggerFactory.getLogger(Api.class);
    private static final BigDecimal MAX_MAGNITUDE = new BigDecimal("10000000");
    private static final int MAX_INACTIVITY_SECONDS = 365 * 24 * 60 * 60;
    private static final long SSE_TIMEOUT_MS = 120_000L;
    private static final long CHANGE_LOG_RETENTION_MS = 24L * 60 * 60 * 1000;

    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final Worker worker;
    private final Access access;
    private final List<SseEmitter> clients=new CopyOnWriteArrayList<>();
    private final ScheduledExecutorService sseExecutor = Executors.newSingleThreadScheduledExecutor(r->{
        var t=new Thread(r,"sse-publisher");
        t.setDaemon(true);
        return t;
    });
    private volatile long lastPrune;

    @Value("${ops.demo}") boolean demo;

    Api(JdbcTemplate db,TransactionTemplate tx,Worker worker,Access access){
        this.access=access;
        this.db=db;
        this.tx=tx;
        this.worker=worker;
        this.sseExecutor.scheduleWithFixedDelay(this::publishSafe,1000,1000,TimeUnit.MILLISECONDS);
    }

    @PreDestroy
    void shutdown(){
        sseExecutor.shutdownNow();
        for(var c:clients){
            try{c.complete();}catch(Exception ignored){}
        }
        clients.clear();
    }

    long now(){return System.currentTimeMillis();}
    void check(boolean ok,String message){
        if(!ok)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,message);
    }
    Map<String,Object> one(String query,Object... params){
        var rows=db.queryForList(query,params);
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Record not found");
        return rows.getFirst();
    }
    private BigDecimal parseReading(Object raw){
        check(raw instanceof Number,"Check type, numeric value and unit");
        if(raw instanceof Double d) check(Double.isFinite(d),"Measurement must be finite");
        if(raw instanceof Float f) check(Float.isFinite(f),"Measurement must be finite");
        BigDecimal value;
        try{
            value=new BigDecimal(raw.toString());
        }catch(NumberFormatException ex){
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Measurement must be a finite number");
        }
        check(value.stripTrailingZeros().scale()<=3 && value.abs().compareTo(MAX_MAGNITUDE)<0,"Measurement outside precision");
        return value;
    }

    record Sample(@NotNull @Pattern(regexp="[a-zA-Z0-9_-]{1,40}") String eventId,
        @NotNull @Pattern(regexp="[a-zA-Z0-9_-]{1,40}") String deviceId,@NotNull Instant timestamp,
        @NotNull String eventType,@NotNull Map<String,Object> payload,boolean replay){}

    @PostMapping("/events")
    ResponseEntity<?> accept(@Valid @RequestBody Sample s,HttpServletRequest request){
        access.checkDevice(s.deviceId(),request,true);
        var data=s.payload();
        BigDecimal value;
        if(s.eventType.equals("smoke_detected")){
            check(data.size()==1 && data.get("detected") instanceof Boolean,"Expected detected boolean");
            value=(boolean)data.get("detected")?BigDecimal.ONE:BigDecimal.ZERO;
        }else{
            String unit=switch(s.eventType){case "temperature"->"C";case "battery"->"%";default->"";};
            check(!unit.isEmpty() && data.size()==2 && unit.equals(data.get("unit")),"Check type, numeric value and unit");
            value=parseReading(data.get("value"));
            if(unit.equals("%"))check(value.signum()>=0 && value.compareTo(BigDecimal.valueOf(100))<=0,"Battery must be 0 to 100");
        }
        // Retry transient InnoDB deadlocks with a fresh transaction each attempt.
        for(int attempt=1;;attempt++){
            try{
                return tx.execute(status->ingest(s,value));
            }catch(CannotAcquireLockException ex){
                if(attempt>=3) throw ex;
                log.warn("Retrying ingestion after lock contention event={} device={} attempt={}",s.eventId,s.deviceId,attempt);
                try{Thread.sleep(attempt*25L);}catch(InterruptedException ie){
                    Thread.currentThread().interrupt();
                    throw ex;
                }
            }
        }
    }

    private ResponseEntity<?> ingest(Sample s,BigDecimal value){
        one("SELECT id FROM fleet WHERE id=? FOR UPDATE",s.deviceId);
        long t=now(), cap=s.timestamp.toEpochMilli();
        check(cap>0 && cap<=t+60000,"Invalid capture time");
        try{
            db.update("INSERT INTO samples(id,device,kind,reading,captured,received,replay) VALUES(?,?,?,?,?,?,?)",
                s.eventId,s.deviceId,s.eventType,value,cap,t,s.replay);
        }catch(DuplicateKeyException ex){
            var old=one("SELECT * FROM samples WHERE id=? FOR UPDATE",s.eventId);
            if(!s.deviceId.equals(old.get("device"))||!s.eventType.equals(old.get("kind"))||
               cap!=(long)old.get("captured")||value.compareTo((BigDecimal)old.get("reading"))!=0)
                throw new ResponseStatusException(HttpStatus.CONFLICT,"ID reused with different data");
            return ResponseEntity.ok(Map.of("eventId",s.eventId,"duplicate",true,"processingStatus",old.get("status"),"receivedAt",old.get("received")));
        }
        if(!s.replay && t-cap<=10000)
            db.update("UPDATE fleet SET contact=GREATEST(COALESCE(contact,0),?),revision=revision+1 WHERE id=?",t,s.deviceId);
        worker.change("event.received",s.eventId);
        return ResponseEntity.accepted().body(Map.of("eventId",s.eventId,"duplicate",false,"processingStatus","PENDING","receivedAt",t));
    }

    @PostMapping("/devices/{id}/heartbeat")
    @Transactional
    Object heartbeat(@PathVariable String id,HttpServletRequest request){
        access.checkDevice(id,request,false);
        long t=now();
        if(db.update("UPDATE fleet SET contact=GREATEST(COALESCE(contact,0),?),revision=revision+1 WHERE id=?",t,id)==0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        worker.change("device.updated",id);
        return Map.of("deviceId",id,"lastContactAt",t,"connectivity","ONLINE");
    }

    record Rule(@NotBlank @Size(max=100) String name,String targetDeviceId,@NotNull String kind,
        String eventType,String comparison,@Digits(integer=7,fraction=3) BigDecimal limit,Integer durationSeconds,
        @NotBlank @Size(max=120) String recipient,@NotNull Boolean enabled,Integer expectedVersion){}
    @PostMapping("/rules")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Object create(@Valid @RequestBody Rule r){
        db.update("INSERT INTO rules(created) VALUES(?)",now());
        return save(db.queryForObject("SELECT LAST_INSERT_ID()",Long.class),1,r);
    }
    @PatchMapping("/rules/{id}")
    @Transactional
    Object edit(@PathVariable long id,@Valid @RequestBody Rule r){
        check(r.expectedVersion!=null,"expectedVersion is required");
        one("SELECT id FROM rules WHERE id=? FOR UPDATE",id);
        var current=one("SELECT version FROM rule_versions WHERE rule_id=? AND ends IS NULL FOR UPDATE",id);
        if(!current.get("version").equals(r.expectedVersion))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Rule changed. Reload before editing.");
        return save(id,r.expectedVersion+1,r);
    }
    Object save(long id,int version,Rule r){
        String target=r.targetDeviceId==null||r.targetDeviceId.isBlank()?null:r.targetDeviceId.trim();
        String name=r.name.trim(), recipient=r.recipient.trim();
        check(!name.isEmpty() && !recipient.isEmpty(),"Name and recipient are required");
        if(target!=null)one("SELECT id FROM fleet WHERE id=?",target);
        boolean threshold=r.kind.equals("THRESHOLD"), silent=r.kind.equals("INACTIVITY");
        check(threshold||silent||r.kind.equals("NAMED_EVENT"),"Unknown rule type");
        if(threshold){
            check(("temperature".equals(r.eventType)||"battery".equals(r.eventType)) &&
                ("LT".equals(r.comparison)||"GT".equals(r.comparison)) && r.limit!=null && r.durationSeconds==null,"Invalid threshold");
        }else{
            check(r.limit==null && r.comparison==null,"Remove threshold fields");
            check(silent?r.durationSeconds!=null && r.durationSeconds>0 && r.durationSeconds<=MAX_INACTIVITY_SECONDS && r.eventType==null:
                "smoke_detected".equals(r.eventType)&&r.durationSeconds==null,"Invalid duration or event type");
        }
        long t=now();
        db.update("UPDATE rule_versions SET ends=? WHERE rule_id=? AND ends IS NULL",t,id);
        db.update("INSERT INTO rule_versions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)",id,version,name,target,
            r.kind,r.eventType,r.comparison,r.limit,r.durationSeconds,recipient,r.enabled,t);
        worker.change("rule.updated",id);
        return one("SELECT * FROM rule_versions WHERE rule_id=? AND version=?",id,version);
    }
    @GetMapping("/rules")
    Object rules(){return db.queryForList("SELECT * FROM rule_versions WHERE ends IS NULL ORDER BY rule_id");}

    record Action(@NotNull Long expectedRevision,@Size(max=500) String note){}
    @PostMapping("/incidents/{id}/{command}")
    @Transactional
    Object act(@PathVariable long id,@PathVariable String command,@Valid @RequestBody Action action,Principal principal){
        var device=one("SELECT device FROM cases_log WHERE id=?",id).get("device");
        one("SELECT id FROM fleet WHERE id=? FOR UPDATE",device);
        boolean ack=command.equals("acknowledge");
        check(ack||command.equals("resolve"),"Invalid action");
        long t=now();
        String next=ack?"ACKNOWLEDGED":"RESOLVED";
        int n=db.update("UPDATE cases_log SET state=?,revision=revision+1,"+(ack?"acknowledged":"resolved")+"=? WHERE id=? AND revision=? AND state=?",
            next,t,id,action.expectedRevision,ack?"OPEN":"ACKNOWLEDGED");
        if(n!=1)throw new ResponseStatusException(HttpStatus.CONFLICT,"Incident changed. Review and retry.");
        if(!ack)db.update("DELETE FROM active_incidents WHERE incident=?",id);
        db.update("INSERT INTO actions VALUES(?,?,?,?,?)",id,next,principal==null?"Asha":principal.getName(),action.note,t);
        worker.change("incident.updated",id);
        return one("SELECT * FROM cases_log WHERE id=? FOR UPDATE",id);
    }

    @GetMapping("/devices")
    Object devices(){
        return db.queryForList("""
          SELECT f.*,MAX(s.captured) measured,
          MAX(IF(s.kind='temperature',s.reading,NULL)) temperature,
          MAX(IF(s.kind='temperature',s.captured,NULL)) temperatureAt,
          MAX(IF(s.kind='battery',s.reading,NULL)) battery,
          MAX(IF(s.kind='battery',s.captured,NULL)) batteryAt,
          MAX(IF(s.kind='smoke_detected',s.reading,NULL)) smoke,
          MAX(IF(s.kind='smoke_detected',s.captured,NULL)) smokeAt
          FROM fleet f LEFT JOIN latest_readings l ON f.id=l.device
          LEFT JOIN samples s ON s.id=l.sample GROUP BY f.id ORDER BY f.id
          """);
    }
    @GetMapping("/devices/{id}")
    Object device(@PathVariable String id){return Map.of("device",one("SELECT * FROM fleet WHERE id=?",id),
        "readings",db.queryForList("SELECT s.* FROM latest_readings l JOIN samples s ON s.id=l.sample WHERE l.device=?",id));}
    @GetMapping("/events")
    Object events(@RequestParam(required=false) String deviceId,@RequestParam(defaultValue="0") int offset){
        check(offset>=0,"Invalid offset");
        return db.queryForList("SELECT * FROM samples WHERE (? IS NULL OR device=?) ORDER BY received DESC,id DESC LIMIT 50 OFFSET ?",deviceId,deviceId,offset);
    }
    @GetMapping("/events/{id}")
    Object event(@PathVariable String id){return Map.of("sample",one("SELECT * FROM samples WHERE id=?",id),
        "decisions",db.queryForList("SELECT d.*,l.incident FROM decisions d LEFT JOIN links l ON d.id=l.decision WHERE d.sample=?",id));}
    @GetMapping("/incidents")
    Object incidents(){
        return db.queryForList("""
            SELECT c.*,r.name,r.kind,r.metric,r.comparison,r.threshold,n.status delivery,n.error,
            (SELECT COUNT(*) FROM links WHERE incident=c.id) matches
            FROM cases_log c JOIN rule_versions r ON r.rule_id=c.rule_id AND r.version=c.opening_version
            LEFT JOIN notifications n ON n.incident=c.id ORDER BY c.resolved IS NULL DESC,c.id DESC LIMIT 100
            """);
    }
    @GetMapping("/incidents/{id}/evidence")
    Object evidence(@PathVariable long id){
        return db.queryForList("SELECT d.*,s.reading,s.kind metric FROM links l JOIN decisions d ON d.id=l.decision LEFT JOIN samples s ON s.id=d.sample WHERE incident=? ORDER BY d.id DESC LIMIT 100",id);
    }
    @GetMapping("/incidents/{id}")
    Object incident(@PathVariable long id){
        var inc=one("""
            SELECT c.*,r.name,r.kind,r.metric,r.comparison,r.threshold,r.seconds
            FROM cases_log c JOIN rule_versions r ON r.rule_id=c.rule_id AND r.version=c.opening_version
            WHERE c.id=?
            """,id);
        var latest=db.queryForList("SELECT s.* FROM latest_readings l JOIN samples s ON s.id=l.sample WHERE l.device=?",inc.get("device"));
        return Map.of("incident",inc,"evidence",evidence(id),
            "actions",db.queryForList("SELECT * FROM actions WHERE incident=? ORDER BY acted",id),
            "latestReadings",latest);
    }
    @GetMapping("/overview")
    @Transactional(readOnly=true)
    Object overview(){
        return Map.of("devices",devices(),"events",events(null,0),"incidents",incidents(),"rules",rules(),"now",now(),
            "recent",db.queryForObject("SELECT COUNT(*) FROM samples WHERE received>=?",Long.class,now()-300000),
            "open",db.queryForObject("SELECT COUNT(*) FROM cases_log WHERE state='OPEN'",Long.class),
            "ack",db.queryForObject("SELECT COUNT(*) FROM cases_log WHERE state='ACKNOWLEDGED'",Long.class),
            "health",health());
    }
    @GetMapping("/operations")
    Object health(){
        Map<String,Object> res=new LinkedHashMap<>();
        res.put("worker",worker.lastRun);
        res.put("receiver",worker.receiver);
        res.put("demo",demo);
        res.put("waiting",db.queryForObject("SELECT COUNT(*) FROM samples WHERE status='PENDING'",Long.class));
        res.put("failed",db.queryForObject("SELECT COUNT(*) FROM samples WHERE status='FAILED'",Long.class));
        Long oldest=db.queryForObject("SELECT MIN(received) FROM samples WHERE status='PENDING'",Long.class);
        res.put("oldestPendingMs",oldest==null?0L:Math.max(0L,now()-oldest));
        res.put("workerEnabled",worker.enabled);
        res.put("lastRunAgeMs",worker.lastRun==0?null:Math.max(0L,now()-worker.lastRun));
        res.put("notificationsPending",db.queryForObject("SELECT COUNT(*) FROM notifications WHERE status='PENDING'",Long.class));
        res.put("notificationsFailed",db.queryForObject("SELECT COUNT(*) FROM notifications WHERE status='FAILED'",Long.class));
        res.put("deliveries",db.queryForList("SELECT * FROM notifications ORDER BY incident DESC LIMIT 10"));
        if(demo) res.put("inbox",db.queryForList("SELECT * FROM demo_inbox ORDER BY incident DESC LIMIT 10"));
        return res;
    }
    @PostMapping("/demo/receiver")
    Object receiver(@RequestParam boolean enabled){
        if(!demo)throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        worker.receiver=enabled;
        log.info("Demo receiver set enabled={}",enabled);
        return Map.of("receiver",enabled);
    }
    @GetMapping("/stream")
    SseEmitter stream(){
        var client=new SseEmitter(SSE_TIMEOUT_MS);
        clients.add(client);
        client.onCompletion(()->clients.remove(client));
        client.onError(e->clients.remove(client));
        client.onTimeout(()->clients.remove(client));
        return client;
    }
    private void publishSafe(){
        try{publish();}
        catch(RuntimeException ex){log.warn("SSE publish tick failed: {}",ex.getMessage());}
    }
    private void publish(){
        long t=now();
        if(t-lastPrune>60_000L){
            lastPrune=t;
            db.update("DELETE FROM change_log WHERE published=true AND created<? LIMIT 1000",t-CHANGE_LOG_RETENTION_MS);
        }
        var changes=db.queryForList("SELECT * FROM change_log WHERE published=false ORDER BY id LIMIT 500");
        if(changes.isEmpty() && clients.isEmpty())return;
        // Coalesce large backlogs into a compact refresh signal so reconnecting browsers do not storm the API.
        List<?> payload=changes.size()>=500
            ? List.of(Map.of("kind","snapshot.refresh","entity","all","created",t))
            : changes;
        var eventData=Map.of("changes",payload,"now",t);
        for(var client:clients){
            try{client.send(SseEmitter.event().data(eventData));}
            catch(IOException|IllegalStateException e){clients.remove(client);}
        }
        if(!changes.isEmpty()){
            db.batchUpdate("UPDATE change_log SET published=true WHERE id=?",
                changes.stream().map(c->new Object[]{c.get("id")}).toList());
        }
    }
}

@RestController
class Probes {
    private final JdbcTemplate db;
    Probes(JdbcTemplate db){this.db=db;}
    @GetMapping("/actuator/health/liveness")
    Object live(){return Map.of("status","UP");}
    @GetMapping("/actuator/health/readiness")
    Object ready(){
        try{
            Long count=db.queryForObject("SELECT COUNT(*) FROM install_history WHERE version=2",Long.class);
            if(count==null || count<1) throw new IllegalStateException("Schema not initialized");
            return live();
        }catch(Exception e){throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,"Database not ready");}
    }
}
