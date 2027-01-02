package local.appscrip;

import java.sql.PreparedStatement;
import java.sql.Statement;
import java.util.*;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.concurrent.*;
import java.io.IOException;
import java.util.stream.Collectors;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;
import java.security.Principal;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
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
    private static final long OVERVIEW_CACHE_TTL_MS = 5000L;

    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final Worker worker;
    private final Access access;
    private final MeterRegistry meters;
    private final Counter acceptedCounter;
    private final Counter duplicateCounter;
    private final Counter overloadCounter;
    private final Counter rateLimitCounter;
    private final DeviceRateLimiter rateLimiter=new DeviceRateLimiter();
    private final List<SseEmitter> clients=new CopyOnWriteArrayList<>();
    private final ScheduledExecutorService sseExecutor = Executors.newSingleThreadScheduledExecutor(r->{
        var t=new Thread(r,"sse-publisher");
        t.setDaemon(true);
        return t;
    });
    private volatile long lastPrune;
    private record CachedOverview(long expiresAt,Map<String,Object> payload){}
    private volatile CachedOverview overviewCache;

    @Value("${ops.demo}") boolean demo;
    @Value("${ops.max-pending:5000}") long maxPending;
    @Value("${ops.device-rate-per-sec:0}") double deviceRatePerSec;

    static class DeviceRateLimiter {
        private static final int MAX_TRACKED_DEVICES = 4_096;
        private static final class Bucket {
            double tokens;
            long lastRefillNanos;
            Bucket(double tokens,long nowNanos){this.tokens=tokens;this.lastRefillNanos=nowNanos;}
        }
        private final ConcurrentHashMap<String,Bucket> buckets=new ConcurrentHashMap<>();

        boolean allow(String deviceId,double ratePerSec){
            return allowAt(deviceId,ratePerSec,System.nanoTime());
        }

        boolean allowAt(String deviceId,double ratePerSec,long nowNanos){
            if(ratePerSec<=0)return true;
            double capacity=Math.max(2.0,ratePerSec*2.0);
            if(!buckets.containsKey(deviceId) && buckets.size()>=MAX_TRACKED_DEVICES){
                long staleBefore=nowNanos-TimeUnit.MINUTES.toNanos(10);
                buckets.entrySet().removeIf(e->e.getValue().lastRefillNanos<staleBefore);
                if(buckets.size()>=MAX_TRACKED_DEVICES){
                    var first=buckets.keys();
                    if(first.hasMoreElements())buckets.remove(first.nextElement());
                }
            }
            Bucket b=buckets.computeIfAbsent(deviceId,k->new Bucket(capacity,nowNanos));
            synchronized(b){
                double elapsedSec=Math.max(0.0,(nowNanos-b.lastRefillNanos)/1_000_000_000.0);
                b.tokens=Math.min(capacity,b.tokens+elapsedSec*ratePerSec);
                b.lastRefillNanos=nowNanos;
                if(b.tokens<1.0)return false;
                b.tokens-=1.0;
                return true;
            }
        }
    }

    Api(JdbcTemplate db,TransactionTemplate tx,Worker worker,Access access,MeterRegistry meters){
        this.access=access;
        this.db=db;
        this.tx=tx;
        this.worker=worker;
        this.meters=meters;
        this.acceptedCounter=meters.counter("relay.events.accepted");
        this.duplicateCounter=meters.counter("relay.events.duplicate");
        this.overloadCounter=meters.counter("relay.events.rejected.overload");
        this.rateLimitCounter=meters.counter("relay.events.rejected.ratelimit");
        Gauge.builder("relay.queue.pending",this,a->a.safeCount("SELECT COUNT(*) FROM samples WHERE status='PENDING'")).register(meters);
        Gauge.builder("relay.worker.last_run_age_ms",this,a->{long r=a.worker.getLastRun();return r==0?-1:Math.max(0,a.now()-r);}).register(meters);
        this.sseExecutor.scheduleWithFixedDelay(this::publishSafe,1000,1000,TimeUnit.MILLISECONDS);
    }

    private double safeCount(String sql){
        try{
            Long v=db.queryForObject(sql,Long.class);
            return v==null?0:v;
        }catch(RuntimeException ex){
            return -1;
        }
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
    private void invalidateOverview(){overviewCache=null;}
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

    private long insertReturningId(String sql,Object... params){
        var keys=new GeneratedKeyHolder();
        db.update(con->{
            PreparedStatement ps=con.prepareStatement(sql,Statement.RETURN_GENERATED_KEYS);
            for(int i=0;i<params.length;i++) ps.setObject(i+1,params[i]);
            return ps;
        },keys);
        Number id=keys.getKey();
        if(id==null) throw new IllegalStateException("Expected generated primary key");
        return id.longValue();
    }

    private String snapshotRules(String deviceId,String eventType){
        var rows=db.queryForList("""
            SELECT rule_id,version FROM rule_versions
            WHERE ends IS NULL AND enabled=true AND metric=? AND (device IS NULL OR device=?)
            ORDER BY rule_id
            """,eventType,deviceId);
        return rows.stream().map(r->r.get("rule_id")+":"+r.get("version")).collect(Collectors.joining(","));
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
        // Check backpressure outside the fleet row lock to avoid lengthening lock hold times under burst load.
        // For new IDs we still check non-locking existence first so idempotent retries return 200.
        if(maxPending>0){
            Long waiting=db.queryForObject("SELECT COUNT(*) FROM samples WHERE status='PENDING'",Long.class);
            if(waiting!=null && waiting>=maxPending){
                var maybeExisting=db.queryForList("SELECT * FROM samples WHERE id=?",s.eventId);
                if(!maybeExisting.isEmpty()){
                    long cap=s.timestamp.toEpochMilli();
                    check(cap>0 && cap<=now()+60000,"Invalid capture time");
                    return duplicateResponse(s,cap,value,maybeExisting.getFirst());
                }
                overloadCounter.increment();
                log.warn("Backpressure triggered waiting={} maxPending={} event={} device={}",waiting,maxPending,s.eventId,s.deviceId);
                return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                    .header("Retry-After","2")
                    .body(InputChecks.problem(429,"Ingestion queue is temporarily full. Retry shortly.",Map.of()));
            }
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

        // Check existing ID before rate shedding so idempotent retries still succeed with 200.
        var existing=db.queryForList("SELECT * FROM samples WHERE id=? FOR UPDATE",s.eventId);
        if(!existing.isEmpty()){
            return duplicateResponse(s,cap,value,existing.getFirst());
        }

        if(!rateLimiter.allow(s.deviceId,deviceRatePerSec)){
            rateLimitCounter.increment();
            log.warn("Per-device rate limit triggered device={} ratePerSec={} event={}",s.deviceId,deviceRatePerSec,s.eventId);
            return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .header("Retry-After","1")
                .body(InputChecks.problem(429,"Device rate limit exceeded. Retry shortly.",Map.of()));
        }

        String ruleSnapshot=snapshotRules(s.deviceId,s.eventType);
        String traceId=MDC.get("traceId");
        try{
            db.update("INSERT INTO samples(id,device,kind,reading,captured,received,replay,rule_snapshot,trace_id) VALUES(?,?,?,?,?,?,?,?,?)",
                s.eventId,s.deviceId,s.eventType,value,cap,t,s.replay,ruleSnapshot,traceId);
        }catch(DuplicateKeyException ex){
            var old=one("SELECT * FROM samples WHERE id=? FOR UPDATE",s.eventId);
            return duplicateResponse(s,cap,value,old);
        }
        if(!s.replay && t-cap<=10000)
            db.update("UPDATE fleet SET contact=GREATEST(COALESCE(contact,0),?),revision=revision+1 WHERE id=?",t,s.deviceId);
        worker.change("event.received",s.eventId);
        invalidateOverview();
        acceptedCounter.increment();
        return ResponseEntity.accepted().body(Map.of("eventId",s.eventId,"duplicate",false,"processingStatus","PENDING","receivedAt",t));
    }

    private ResponseEntity<?> duplicateResponse(Sample s,long cap,BigDecimal value,Map<String,Object> old){
        if(!s.deviceId.equals(old.get("device"))||!s.eventType.equals(old.get("kind"))||
           cap!=(long)old.get("captured")||value.compareTo((BigDecimal)old.get("reading"))!=0)
            throw new ResponseStatusException(HttpStatus.CONFLICT,"ID reused with different data");
        duplicateCounter.increment();
        return ResponseEntity.ok(Map.of("eventId",s.eventId,"duplicate",true,"processingStatus",old.get("status"),"receivedAt",old.get("received")));
    }

    private void recordAudit(String action,String entityType,String entityId,Principal principal,String summary){
        String actor=principal==null?"Asha":principal.getName();
        String clipped=summary.length()>300?summary.substring(0,300):summary;
        db.update("INSERT INTO admin_audit(action,entity_type,entity_id,actor,summary,created) VALUES(?,?,?,?,?,?)",
            action,entityType,entityId,actor,clipped,now());
    }

    private double gaugeValue(String name){
        var g=meters.find(name).gauge();
        return g==null?0:g.value();
    }

    @GetMapping("/operations/metrics")
    Object adminMetrics(){
        Map<String,Object> m=new LinkedHashMap<>();
        m.put("accepted",Math.round(acceptedCounter.count()));
        m.put("duplicate",Math.round(duplicateCounter.count()));
        m.put("rejectedOverload",Math.round(overloadCounter.count()));
        m.put("rejectedRateLimit",Math.round(rateLimitCounter.count()));
        m.put("queuePending",Math.round(gaugeValue("relay.queue.pending")));
        m.put("workerLastRunAgeMs",Math.round(gaugeValue("relay.worker.last_run_age_ms")));
        m.put("hikariActive",Math.round(gaugeValue("hikaricp.connections.active")));
        m.put("hikariIdle",Math.round(gaugeValue("hikaricp.connections.idle")));
        m.put("hikariMax",Math.round(gaugeValue("hikaricp.connections.max")));
        m.put("uptimeSeconds",Math.round(gaugeValue("process.uptime")));
        return m;
    }

    @GetMapping("/operations/audit")
    Object adminAudit(@RequestParam(defaultValue="30") int limit){
        check(limit>=1 && limit<=100,"Limit must be 1 to 100");
        return db.queryForList("SELECT id,action,entity_type,entity_id,actor,summary,created FROM admin_audit ORDER BY id DESC LIMIT ?",limit);
    }

    @GetMapping("/devices/keys")
    Object deviceKeys(){
        return db.queryForList("""
            SELECT f.id device,f.site,k.enabled,k.rotated
            FROM fleet f LEFT JOIN device_keys k ON f.id=k.device
            ORDER BY f.id
            """);
    }

    record DeviceToggle(@NotNull Boolean enabled){}

    @PostMapping("/devices/{id}/enabled")
    @Transactional
    Object toggleDevice(@PathVariable String id,@Valid @RequestBody DeviceToggle body,Principal principal){
        one("SELECT id FROM fleet WHERE id=? FOR UPDATE",id);
        int updated=db.update("UPDATE device_keys SET enabled=? WHERE device=?",body.enabled(),id);
        if(updated==0)throw new ResponseStatusException(HttpStatus.NOT_FOUND,"No key record for device.");
        recordAudit(body.enabled()?"DEVICE_ENABLED":"DEVICE_DISABLED","DEVICE",id,principal,
            (body.enabled()?"Enabled":"Disabled")+" device credentials for "+id);
        log.info("Device key toggled id={} enabled={}",id,body.enabled());
        return Map.of("deviceId",id,"enabled",body.enabled());
    }

    record NewDevice(@NotBlank @Pattern(regexp="[a-zA-Z0-9_-]{1,40}") String id,@NotBlank @Size(max=100) String site){}

    @PostMapping("/devices")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Object registerDevice(@Valid @RequestBody NewDevice body,Principal principal){
        String id=body.id().trim(), site=body.site().trim();
        try{
            db.update("INSERT INTO fleet(id,site) VALUES(?,?)",id,site);
        }catch(DuplicateKeyException ex){
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Device already exists.");
        }
        String key=UUID.randomUUID().toString().replace("-","")+UUID.randomUUID().toString().replace("-","").substring(0,8);
        db.update("INSERT INTO device_keys(device,key_hash,enabled,rotated) VALUES(?,?,true,?)",
            id,Access.sha256Hex(key),now());
        recordAudit("DEVICE_REGISTERED","DEVICE",id,principal,"Registered device "+id+" ("+site+")");
        worker.change("device.updated",id);
        invalidateOverview();
        log.info("Registered device id={} site={}",id,site);
        return Map.of("deviceId",id,"site",site,"deviceKey",key);
    }

    @PostMapping("/devices/{id}/rotate-key")
    @Transactional
    Object rotateKey(@PathVariable String id,Principal principal){
        one("SELECT id FROM fleet WHERE id=? FOR UPDATE",id);
        String key=UUID.randomUUID().toString().replace("-","")+UUID.randomUUID().toString().replace("-","").substring(0,8);
        db.update("INSERT INTO device_keys(device,key_hash,enabled,rotated) VALUES(?,?,true,?) ON DUPLICATE KEY UPDATE key_hash=?,enabled=true,rotated=?",
            id,Access.sha256Hex(key),now(),Access.sha256Hex(key),now());
        recordAudit("KEY_ROTATED","DEVICE",id,principal,"Rotated SHA-256 device key for "+id);
        log.info("Rotated device key id={}",id);
        return Map.of("deviceId",id,"deviceKey",key,"rotatedAt",now());
    }

    @PostMapping("/devices/{id}/heartbeat")
    @Transactional
    Object heartbeat(@PathVariable String id,HttpServletRequest request){
        access.checkDevice(id,request,false);
        long t=now();
        if(db.update("UPDATE fleet SET contact=GREATEST(COALESCE(contact,0),?),revision=revision+1 WHERE id=?",t,id)==0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        worker.change("device.updated",id);
        invalidateOverview();
        return Map.of("deviceId",id,"lastContactAt",t,"connectivity","ONLINE");
    }

    record Rule(@NotBlank @Size(max=100) String name,String targetDeviceId,@NotNull String kind,
        String eventType,String comparison,@Digits(integer=7,fraction=3) BigDecimal limit,Integer durationSeconds,
        @NotBlank @Size(max=120) String recipient,@NotNull Boolean enabled,Integer expectedVersion){}
    @PostMapping("/rules")
    @ResponseStatus(HttpStatus.CREATED)
    @Transactional
    Object create(@Valid @RequestBody Rule r,Principal principal){
        long id=insertReturningId("INSERT INTO rules(created) VALUES(?)",now());
        Object saved=save(id,1,r);
        recordAudit("RULE_CREATED","RULE",String.valueOf(id),principal,"Created rule '"+r.name().trim()+"' ("+r.kind()+")");
        return saved;
    }
    @PatchMapping("/rules/{id}")
    @Transactional
    Object edit(@PathVariable long id,@Valid @RequestBody Rule r,Principal principal){
        check(r.expectedVersion!=null,"expectedVersion is required");
        one("SELECT id FROM rules WHERE id=? FOR UPDATE",id);
        var current=one("SELECT version FROM rule_versions WHERE rule_id=? AND ends IS NULL FOR UPDATE",id);
        if(!current.get("version").equals(r.expectedVersion))
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Rule changed. Reload before editing.");
        Object saved=save(id,r.expectedVersion+1,r);
        recordAudit("RULE_UPDATED","RULE",String.valueOf(id),principal,"Updated rule '"+r.name().trim()+"' to v"+(r.expectedVersion+1)+" ("+(r.enabled()?"enabled":"disabled")+")");
        return saved;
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
        invalidateOverview();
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
        invalidateOverview();
        return one("SELECT * FROM cases_log WHERE id=? FOR UPDATE",id);
    }

    @GetMapping("/devices")
    Object devices(){
        return db.queryForList("""
          SELECT f.id,f.site,f.contact,f.revision,MAX(s.captured) measured,
          MAX(IF(s.kind='temperature',s.reading,NULL)) temperature,
          MAX(IF(s.kind='temperature',s.captured,NULL)) temperatureAt,
          MAX(IF(s.kind='battery',s.reading,NULL)) battery,
          MAX(IF(s.kind='battery',s.captured,NULL)) batteryAt,
          MAX(IF(s.kind='smoke_detected',s.reading,NULL)) smoke,
          MAX(IF(s.kind='smoke_detected',s.captured,NULL)) smokeAt
          FROM fleet f LEFT JOIN latest_readings l ON f.id=l.device
          LEFT JOIN samples s ON s.id=l.sample
          GROUP BY f.id,f.site,f.contact,f.revision ORDER BY f.id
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
            COALESCE(lc.matches,0) matches
            FROM cases_log c JOIN rule_versions r ON r.rule_id=c.rule_id AND r.version=c.opening_version
            LEFT JOIN notifications n ON n.incident=c.id
            LEFT JOIN (SELECT incident,COUNT(*) AS matches FROM links GROUP BY incident) lc ON lc.incident=c.id
            ORDER BY c.resolved IS NULL DESC,c.id DESC LIMIT 100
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
    private Map<String,List<BigDecimal>> sparklines(){
        var rows=db.queryForList("""
            SELECT device,reading FROM (
                SELECT device,reading,captured,id,
                       ROW_NUMBER() OVER (PARTITION BY device ORDER BY captured DESC,id DESC) AS rn
                FROM samples WHERE kind='temperature'
            ) t WHERE rn<=10 ORDER BY device,captured ASC,id ASC
            """);
        Map<String,List<BigDecimal>> map=new LinkedHashMap<>();
        for(var r:rows){
            map.computeIfAbsent((String)r.get("device"),k->new ArrayList<>())
               .add((BigDecimal)r.get("reading"));
        }
        return map;
    }

    @GetMapping("/overview")
    @Transactional(readOnly=true)
    Object overview(){
        long t=now();
        CachedOverview cached=overviewCache;
        if(cached!=null && t<cached.expiresAt()) return cached.payload();
        Map<String,Object> payload=new LinkedHashMap<>();
        payload.put("devices",devices());
        payload.put("sparklines",sparklines());
        payload.put("events",events(null,0));
        payload.put("incidents",incidents());
        payload.put("rules",rules());
        payload.put("now",t);
        payload.put("recent",db.queryForObject("SELECT COUNT(*) FROM samples WHERE received>=?",Long.class,t-300000));
        payload.put("open",db.queryForObject("SELECT COUNT(*) FROM cases_log WHERE state='OPEN'",Long.class));
        payload.put("ack",db.queryForObject("SELECT COUNT(*) FROM cases_log WHERE state='ACKNOWLEDGED'",Long.class));
        payload.put("health",health());
        overviewCache=new CachedOverview(t+OVERVIEW_CACHE_TTL_MS,payload);
        return payload;
    }
    @GetMapping("/operations")
    Object health(){
        Map<String,Object> res=new LinkedHashMap<>();
        long lastRun=worker.getLastRun();
        res.put("worker",lastRun);
        res.put("receiver",worker.isReceiverEnabled());
        res.put("demo",demo);
        res.put("waiting",db.queryForObject("SELECT COUNT(*) FROM samples WHERE status='PENDING'",Long.class));
        res.put("failed",db.queryForObject("SELECT COUNT(*) FROM samples WHERE status='FAILED'",Long.class));
        Long oldest=db.queryForObject("SELECT MIN(received) FROM samples WHERE status='PENDING'",Long.class);
        res.put("oldestPendingMs",oldest==null?0L:Math.max(0L,now()-oldest));
        res.put("workerEnabled",worker.enabled);
        res.put("lastRunAgeMs",lastRun==0?null:Math.max(0L,now()-lastRun));
        res.put("maxPending",maxPending);
        res.put("deviceRatePerSec",deviceRatePerSec);
        res.put("notificationsPending",db.queryForObject("SELECT COUNT(*) FROM notifications WHERE status='PENDING'",Long.class));
        res.put("notificationsFailed",db.queryForObject("SELECT COUNT(*) FROM notifications WHERE status='FAILED'",Long.class));
        res.put("deliveries",db.queryForList("SELECT * FROM notifications ORDER BY incident DESC LIMIT 10"));
        if(demo) res.put("inbox",db.queryForList("SELECT * FROM demo_inbox ORDER BY incident DESC LIMIT 10"));
        return res;
    }
    @PostMapping("/demo/receiver")
    Object receiver(@RequestParam boolean enabled){
        if(!demo)throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        worker.setReceiverEnabled(enabled);
        invalidateOverview();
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
        if(!changes.isEmpty())invalidateOverview();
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
