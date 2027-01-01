package local.appscrip;

import java.util.*;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.concurrent.CopyOnWriteArrayList;
import java.io.IOException;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.scheduling.annotation.Scheduled;

@RestController
@RequestMapping("/api/v1")
public class Api {
    private final JdbcTemplate db;
    private final Worker worker;
    private final List<SseEmitter> clients=new CopyOnWriteArrayList<>();
    @Value("${ops.demo}") boolean demo;
    Api(JdbcTemplate db,Worker worker){this.db=db;this.worker=worker;}
    long now(){return System.currentTimeMillis();}
    void check(boolean ok,String message){
        if(!ok)throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,message);
    }
    Map<String,Object> one(String query,Object... params){
        var rows=db.queryForList(query,params);
        if(rows.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Record not found");
        return rows.getFirst();
    }
    record Sample(@NotNull @Pattern(regexp="[a-zA-Z0-9-]{1,40}") String eventId,
        @NotNull @Pattern(regexp="D[123]") String deviceId,@NotNull Instant timestamp,
        @NotNull String eventType,@NotNull Map<String,Object> payload,boolean replay){}
    @PostMapping("/events")
    @Transactional
    ResponseEntity<?> accept(@Valid @RequestBody Sample s){
        var data=s.payload();
        BigDecimal value;
        if(s.eventType.equals("smoke_detected")){
            check(data.size()==1 && data.get("detected") instanceof Boolean,"Expected detected boolean");
            value=(boolean)data.get("detected")?BigDecimal.ONE:BigDecimal.ZERO;
        }else{
            String unit=switch(s.eventType){case "temperature"->"C";case "battery"->"%";default->"";};
            check(!unit.isEmpty() && data.size()==2 && unit.equals(data.get("unit")) && data.get("value") instanceof Number,"Check type, numeric value and unit");
            value=new BigDecimal(data.get("value").toString());
            check(value.scale()<=3 && value.abs().doubleValue()<10000000,"Measurement outside precision");
            if(unit.equals("%"))check(value.signum()>=0 && value.doubleValue()<=100,"Battery must be 0 to 100");
        }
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
        if(!s.replay && t-cap<=10000)db.update("UPDATE fleet SET contact=?,revision=revision+1 WHERE id=?",t,s.deviceId);
        worker.change("event.received",s.eventId);
        return ResponseEntity.accepted().body(Map.of("eventId",s.eventId,"duplicate",false,"processingStatus","PENDING","receivedAt",t));
    }
    @PostMapping("/devices/{id}/heartbeat")
    @Transactional
    Object heartbeat(@PathVariable String id){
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
        one("SELECT id FROM rules WHERE id=? FOR UPDATE",id);
        var current=one("SELECT version FROM rule_versions WHERE rule_id=? AND ends IS NULL FOR UPDATE",id);
        if(!current.get("version").equals(r.expectedVersion))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Rule changed. Reload before editing.");
        return save(id,r.expectedVersion+1,r);
    }
    Object save(long id,int version,Rule r){
        if(r.targetDeviceId!=null)one("SELECT id FROM fleet WHERE id=?",r.targetDeviceId);
        boolean threshold=r.kind.equals("THRESHOLD"), silent=r.kind.equals("INACTIVITY");
        check(threshold||silent||r.kind.equals("NAMED_EVENT"),"Unknown rule type");
        if(threshold){
            check(("temperature".equals(r.eventType)||"battery".equals(r.eventType)) &&
                ("LT".equals(r.comparison)||"GT".equals(r.comparison)) && r.limit!=null && r.durationSeconds==null,"Invalid threshold");
        }else{
            check(r.limit==null && r.comparison==null,"Remove threshold fields");
            check(silent?r.durationSeconds!=null && r.durationSeconds>0 && r.eventType==null:
                "smoke_detected".equals(r.eventType)&&r.durationSeconds==null,"Invalid duration or event type");
        }
        long t=now();
        db.update("UPDATE rule_versions SET ends=? WHERE rule_id=? AND ends IS NULL",t,id);
        db.update("INSERT INTO rule_versions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)",id,version,r.name,r.targetDeviceId,
            r.kind,r.eventType,r.comparison,r.limit,r.durationSeconds,r.recipient,r.enabled,t);
        worker.change("rule.updated",id);
        return one("SELECT * FROM rule_versions WHERE rule_id=? AND version=?",id,version);
    }
    @GetMapping("/rules")
    Object rules(){return db.queryForList("SELECT * FROM rule_versions WHERE ends IS NULL ORDER BY rule_id");}

    record Action(@NotNull Long expectedRevision,@Size(max=500) String note){}
    @PostMapping("/incidents/{id}/{command}")
    @Transactional
    Object act(@PathVariable long id,@PathVariable String command,@Valid @RequestBody Action action){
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
        db.update("INSERT INTO actions VALUES(?,?,'Asha',?,?)",id,next,action.note,t);
        worker.change("incident.updated",id);
        return one("SELECT * FROM cases_log WHERE id=? FOR UPDATE",id);
    }

    @GetMapping("/devices")
    Object devices(){
        return db.queryForList("""
          SELECT f.*,MAX(s.captured) measured,
          MAX(IF(s.kind='temperature',s.reading,NULL)) temperature,
          MAX(IF(s.kind='battery',s.reading,NULL)) battery,
          MAX(IF(s.kind='smoke_detected',s.reading,NULL)) smoke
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
            SELECT c.*,r.name,n.status delivery,n.error,
            (SELECT COUNT(*) FROM links WHERE incident=c.id) matches
            FROM cases_log c JOIN rule_versions r ON r.rule_id=c.rule_id AND r.version=c.opening_version
            LEFT JOIN notifications n ON n.incident=c.id ORDER BY c.resolved IS NULL DESC,c.id DESC LIMIT 100
            """);
    }
    @GetMapping("/incidents/{id}/evidence")
    Object evidence(@PathVariable long id){
        return db.queryForList("SELECT d.*,s.reading FROM links l JOIN decisions d ON d.id=l.decision LEFT JOIN samples s ON s.id=d.sample WHERE incident=? ORDER BY d.id DESC LIMIT 100",id);
    }
    @GetMapping("/incidents/{id}")
    Object incident(@PathVariable long id){return Map.of("incident",one("SELECT * FROM cases_log WHERE id=?",id),
        "evidence",evidence(id),"actions",db.queryForList("SELECT * FROM actions WHERE incident=? ORDER BY acted",id));}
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
    Object health(){return Map.of("worker",worker.lastRun,"receiver",worker.receiver,"demo",demo,
        "waiting",db.queryForObject("SELECT COUNT(*) FROM samples WHERE status='PENDING'",Long.class),
        "failed",db.queryForObject("SELECT COUNT(*) FROM samples WHERE status='FAILED'",Long.class),
        "deliveries",db.queryForList("SELECT * FROM notifications ORDER BY incident DESC LIMIT 10"));}
    @PostMapping("/demo/receiver")
    void receiver(@RequestParam boolean enabled){
        if(!demo)throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        worker.receiver=enabled;
    }
    @GetMapping("/stream")
    SseEmitter stream(){
        var client=new SseEmitter(0L);
        clients.add(client);
        client.onCompletion(()->clients.remove(client));
        client.onError(e->clients.remove(client));
        client.onTimeout(()->clients.remove(client));
        return client;
    }
    @Scheduled(fixedDelay=1000)
    void publish(){
        var changes=db.queryForList("SELECT * FROM change_log WHERE published=false ORDER BY id LIMIT 500");
        if(changes.isEmpty() && clients.isEmpty())return;
        for(var client:clients){
            try{client.send(SseEmitter.event().data(Map.of("changes",changes,"now",now())));}
            catch(IOException|IllegalStateException e){clients.remove(client);}
        }
        if(!changes.isEmpty())db.batchUpdate("UPDATE change_log SET published=true WHERE id=?",
            changes.stream().map(c->new Object[]{c.get("id")}).toList());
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
        try{db.queryForObject("SELECT COUNT(*) FROM install_history",Long.class);return live();}
        catch(Exception e){throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE);}
    }
}
