package local.appscrip;

import java.nio.charset.StandardCharsets;
import java.sql.PreparedStatement;
import java.sql.Statement;
import java.util.*;
import java.util.concurrent.*;
import java.util.stream.Collectors;
import jakarta.annotation.PreDestroy;
import java.math.BigDecimal;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;

@Component
class Worker {
    private static final Logger log = LoggerFactory.getLogger(Worker.class);
    private static final int PER_DEVICE_BATCH_CAP = 12;
    private static final int TOTAL_BATCH_CAP = 36;
    private static final long FUTURE_CLOCK_TOLERANCE_MS = 5_000L;
    private static final long CLOCK_JUMP_THRESHOLD_MS = 30_000L;

    final JdbcTemplate db;
    final TransactionTemplate tx;
    final Notifier notifier;
    final Counter processedCounter;
    final Counter failedCounter;
    final Counter incidentsOpenedCounter;

    @Value("${ops.worker}") boolean enabled;
    volatile boolean receiver=true;
    volatile long lastRun;
    private volatile long lastScanWallMs;
    private final ExecutorService evaluators=Executors.newFixedThreadPool(3);

    @PreDestroy
    void stop(){
        evaluators.shutdown();
        try{
            if(!evaluators.awaitTermination(5,TimeUnit.SECONDS))evaluators.shutdownNow();
        }catch(InterruptedException ex){
            evaluators.shutdownNow();
            Thread.currentThread().interrupt();
        }
    }

    Worker(JdbcTemplate db,TransactionTemplate tx,Notifier notifier,MeterRegistry meters){
        this.db=db;
        this.tx=tx;
        this.notifier=notifier;
        this.processedCounter=meters.counter("relay.events.processed");
        this.failedCounter=meters.counter("relay.events.failed");
        this.incidentsOpenedCounter=meters.counter("relay.incidents.opened");
    }

    long now(){return System.currentTimeMillis();}
    void change(String kind,Object id){
        db.update("INSERT INTO change_log(kind,entity,created) VALUES(?,?,?)",kind,id,now());
    }
    long retry(int attempts){return now()+switch(attempts){case 0->1000;case 1->5000;default->30000;};}

    private void putState(String key,String value){
        try{
            db.update("INSERT INTO runtime_state(k,v,updated) VALUES(?,?,?) ON DUPLICATE KEY UPDATE v=?,updated=?",
                key,value,now(),value,now());
        }catch(RuntimeException ex){
            log.debug("Failed to persist runtime_state key={}: {}",key,ex.getMessage());
        }
    }

    boolean isReceiverEnabled(){
        try{
            var rows=db.queryForList("SELECT v FROM runtime_state WHERE k='receiver'");
            if(!rows.isEmpty()){
                boolean persisted=!"false".equals(rows.getFirst().get("v"));
                receiver=persisted;
                return persisted;
            }
        }catch(RuntimeException ignored){}
        return receiver;
    }

    void setReceiverEnabled(boolean value){
        receiver=value;
        putState("receiver",Boolean.toString(value));
    }

    long getLastRun(){
        try{
            var rows=db.queryForList("SELECT updated FROM runtime_state WHERE k='worker_heartbeat'");
            if(!rows.isEmpty()){
                long persisted=(long)rows.getFirst().get("updated");
                return Math.max(lastRun,persisted);
            }
        }catch(RuntimeException ignored){}
        return lastRun;
    }

    private static String truncate(String text){
        return text.length()<=250?text:text.substring(0,250);
    }

    private static int compareUtf8Ids(String a,String b){
        return Arrays.compareUnsigned(a.getBytes(StandardCharsets.UTF_8),b.getBytes(StandardCharsets.UTF_8));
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

    // Fair per-device window query prevents a burst on one device from starving alerts on other devices.
    @Scheduled(fixedDelay=300,initialDelay=1500)
    void process(){
        if(!enabled)return;
        for(int round=0;round<4;round++){
            lastRun=now();
            putState("worker_heartbeat",Long.toString(lastRun));
            var batch=db.queryForList("""
                SELECT id,device FROM (
                  SELECT id,device,received,
                         ROW_NUMBER() OVER (PARTITION BY device ORDER BY received,id) AS rn
                  FROM samples
                  WHERE status='PENDING' AND due<=?
                ) ranked
                WHERE rn<=?
                ORDER BY received,id
                LIMIT ?
                """,now(),PER_DEVICE_BATCH_CAP,TOTAL_BATCH_CAP);
            if(batch.isEmpty())return;
            var groups=batch.stream().collect(Collectors.groupingBy(item->(String)item.get("device")));
            var tasks=groups.values().stream().map(items->CompletableFuture.runAsync(
                ()->processDevice(items),evaluators)).toArray(CompletableFuture[]::new);
            CompletableFuture.allOf(tasks).join();
            if(batch.size()<TOTAL_BATCH_CAP)return;
        }
    }

    private void processDevice(List<Map<String,Object>> batch){
        for(var item:batch){
            Object id=item.get("id");
            String device=(String)item.get("device");
            try{tx.executeWithoutResult(s->evaluate(id,device));}
            catch(RuntimeException ex){
                log.error("Processing failed event={} device={}",id,device,ex);
                String summary="Processing failed ("+ex.getClass().getSimpleName()+")";
                try{
                    tx.executeWithoutResult(s->{
                        db.queryForList("SELECT id FROM fleet WHERE id=? FOR UPDATE",device);
                        var row=db.queryForList("SELECT attempts FROM samples WHERE id=? AND status='PENDING' FOR UPDATE",id);
                        if(row.isEmpty())return;
                        int n=(int)row.getFirst().get("attempts");
                        boolean terminal=n>=3;
                        db.update("UPDATE samples SET reason=?,attempts=attempts+1,status=?,due=? WHERE id=? AND status='PENDING'",
                            summary,terminal?"FAILED":"PENDING",terminal?0L:retry(n),id);
                        if(terminal){
                            failedCounter.increment();
                            log.error("Event exhausted retries event={} device={} attempts={}",id,device,n+1);
                            change("event.failed",id);
                        }
                    });
                }catch(RuntimeException secondary){
                    log.error("Failed to record retry state event={} device={}",id,device,secondary);
                }
            }finally{
                MDC.remove("traceId");
            }
        }
    }

    private List<Map<String,Object>> applicableRules(String kind,String device,long received,String snapshot){
        if(snapshot==null){
            return db.queryForList("""
                SELECT * FROM rule_versions WHERE enabled=true AND metric=? AND (device IS NULL OR device=?)
                AND starts<=? AND (ends IS NULL OR ends>?)
                """,kind,device,received,received);
        }
        if(snapshot.isBlank())return List.of();
        List<Map<String,Object>> rules=new ArrayList<>();
        for(String pair:snapshot.split(",")){
            String[] parts=pair.split(":");
            if(parts.length!=2)continue;
            long ruleId=Long.parseLong(parts[0]);
            int version=Integer.parseInt(parts[1]);
            rules.addAll(db.queryForList("""
                SELECT * FROM rule_versions
                WHERE rule_id=? AND version=? AND enabled=true AND metric=? AND (device IS NULL OR device=?)
                """,ruleId,version,kind,device));
        }
        return rules;
    }

    void evaluate(Object id,String device){
        db.queryForMap("SELECT id FROM fleet WHERE id=? FOR UPDATE",device);
        var pending=db.queryForList("SELECT * FROM samples WHERE id=? AND status='PENDING' FOR UPDATE",id);
        if(pending.isEmpty())return;
        var event=pending.getFirst();
        String traceId=(String)event.get("trace_id");
        if(traceId!=null && !traceId.isBlank()) MDC.put("traceId",traceId);
        String kind=(String)event.get("kind");
        long captured=(long)event.get("captured"),received=(long)event.get("received");
        String snapshot=(String)event.get("rule_snapshot");

        var previous=db.queryForList(
            "SELECT s.captured,s.received,s.id FROM latest_readings l JOIN samples s ON s.id=l.sample WHERE l.device=? AND l.kind=?",
            device,kind);
        boolean futureClock=captured>received+FUTURE_CLOCK_TOLERANCE_MS;
        boolean prevWasFuture=!previous.isEmpty() && (long)previous.getFirst().get("captured")>(long)previous.getFirst().get("received")+FUTURE_CLOCK_TOLERANCE_MS;
        boolean newerThanPrev=previous.isEmpty()
            || captured>(long)previous.getFirst().get("captured")
            || (captured==(long)previous.getFirst().get("captured") && compareUtf8Ids(id.toString(),previous.getFirst().get("id").toString())>0);
        // Never allow a future-clocked sample to poison latest_readings and suppress real-time alerts.
        boolean advanceLatest=!futureClock && (prevWasFuture || newerThanPrev);
        if(advanceLatest)
            db.update("INSERT INTO latest_readings VALUES(?,?,?) ON DUPLICATE KEY UPDATE sample=?",device,kind,id,id);

        boolean supersededByNormal=!previous.isEmpty() && !prevWasFuture && !newerThanPrev;
        List<String> reasons=new ArrayList<>();
        if(supersededByNormal || received-captured>60000){
            reasons.add(received-captured>60000?"History only (older than 60s)":"History only (superseded)");
        }else{
            var rules=applicableRules(kind,device,received,snapshot);
            for(var r:rules){
                BigDecimal value=(BigDecimal)event.get("reading");
                boolean match;
                String detail;
                if("NAMED_EVENT".equals(r.get("kind"))){
                    match=value.signum()>0;
                    detail=kind+"="+match;
                }else{
                    BigDecimal threshold=(BigDecimal)r.get("threshold");
                    String cmp=(String)r.get("comparison");
                    if(threshold==null || (!"GT".equals(cmp) && !"LT".equals(cmp))){
                        log.warn("Skipping invalid rule rule={} version={} device={}",r.get("rule_id"),r.get("version"),device);
                        continue;
                    }
                    String op="GT".equals(cmp)?">":"<";
                    match=value.compareTo(threshold)==("GT".equals(cmp)?1:-1);
                    detail=value.toPlainString()+(match?" ":" not ")+op+" "+threshold.toPlainString();
                }
                reasons.add(decide(device,id,received,r,match,null,detail));
            }
        }
        if(reasons.isEmpty())reasons.add("No applicable rule");
        String result=truncate(String.join(", ",reasons));
        db.update("UPDATE samples SET attempts=attempts+1,processed=?,status='COMPLETED',reason=? WHERE id=?",now(),result,id);
        processedCounter.increment();
        change("event.processed",id);
    }

    String decide(String device,Object sample,long receipt,Map<String,Object> rule,boolean match,Long contact,String detail){
        Object rid=rule.get("rule_id"),version=rule.get("version");
        Long incident=null;
        String outcome="No match";
        if(match){
            boolean closed=db.queryForObject("SELECT COUNT(*) FROM cases_log WHERE device=? AND rule_id=? AND resolved>=?",Long.class,device,rid,receipt)>0;
            var active=db.queryForList("SELECT incident FROM active_incidents WHERE device=? AND rule_id=? FOR UPDATE",Long.class,device,rid);
            if(closed){
                outcome="Suppressed after closure";
            }else if(active.isEmpty()){
                incident=insertReturningId("INSERT INTO cases_log(device,rule_id,opening_version,opened) VALUES(?,?,?,?)",device,rid,version,now());
                db.update("INSERT INTO active_incidents VALUES(?,?,?)",device,rid,incident);
                db.update("INSERT INTO notifications(incident,recipient) VALUES(?,?)",incident,rule.get("recipient"));
                incidentsOpenedCounter.increment();
                outcome="Opened";
            }else{
                incident=active.getFirst();
                db.update("UPDATE cases_log SET revision=revision+1 WHERE id=?",incident);
                outcome="Grouped";
            }
            log.info("Decision event={} device={} rule={} version={} outcome={} detail={} incident={}",sample,device,rid,version,outcome,detail,incident);
        }
        String reason=truncate(detail==null||detail.isBlank()?outcome:outcome+" ("+detail+")");
        long decisionId=insertReturningId(
            "INSERT INTO decisions(device,sample,rule_id,version,reason,checked,last_contact) VALUES(?,?,?,?,?,?,?)",
            device,sample,rid,version,reason,now(),contact);
        if(incident!=null){
            db.update("INSERT INTO links VALUES(?,?)",incident,decisionId);
            change("incident.updated",incident);
        }
        return reason;
    }

    @Scheduled(fixedDelay=5000,initialDelay=2500)
    void scan(){
        if(!enabled)return;
        long current=now();
        long prev=lastScanWallMs;
        lastScanWallMs=current;
        if(prev>0 && current-prev>CLOCK_JUMP_THRESHOLD_MS){
            log.warn("Clock jump or host suspension detected delta={}ms; skipping one inactivity scan cycle",current-prev);
            return;
        }
        for(String id:db.queryForList("SELECT id FROM fleet WHERE contact IS NOT NULL",String.class)){
            tx.executeWithoutResult(s->{
                Long contact=db.queryForObject("SELECT contact FROM fleet WHERE id=? FOR UPDATE",Long.class,id);
                if(contact==null)return;
                long elapsed=now()-contact;
                var rules=db.queryForList("""
                    SELECT * FROM rule_versions WHERE ends IS NULL AND enabled=true AND kind='INACTIVITY'
                    AND (device IS NULL OR device=?) AND seconds*1000<=?
                    """,id,elapsed);
                for(var rule:rules){
                    Object rid=rule.get("rule_id");
                    if(!db.queryForList("SELECT 1 FROM outage_markers WHERE device=? AND rule_id=? AND contact=?",id,rid,contact).isEmpty())continue;
                    db.update("INSERT INTO outage_markers VALUES(?,?,?) ON DUPLICATE KEY UPDATE contact=?",id,rid,contact,contact);
                    decide(id,null,now(),rule,true,contact,"silent "+(elapsed/1000)+"s >= "+rule.get("seconds")+"s");
                }
            });
        }
    }

    @Scheduled(fixedDelay=500,initialDelay=2000)
    void notifyInbox(){
        if(!enabled)return;
        boolean rxEnabled=isReceiverEnabled();
        var ids=db.queryForList(
            "SELECT incident FROM notifications WHERE status='PENDING' AND due<=? ORDER BY due,incident LIMIT 20",
            Long.class,now());
        for(Long id:ids){
            if(!notifier.webhookEnabled()){
                deliverInDb(id,rxEnabled);
                continue;
            }
            // Claim without holding a DB row lock across an external HTTP webhook call.
            long leaseDue=now()+10_000L;
            Map<String,Object> claimed=tx.execute(s->{
                var rows=db.queryForList(
                    "SELECT incident,recipient,attempts FROM notifications WHERE incident=? AND status='PENDING' AND due<=? FOR UPDATE SKIP LOCKED",
                    id,now());
                if(rows.isEmpty())return null;
                var job=rows.getFirst();
                db.update("UPDATE notifications SET due=? WHERE incident=? AND status='PENDING'",leaseDue,id);
                return job;
            });
            if(claimed==null)continue;
            int n=(int)claimed.get("attempts");
            // At-least-once boundary: if the JVM crashes after HTTP 200 and before commit below,
            // the receiver deduplicates via Idempotency-Key: incident-{id}.
            Notifier.DeliveryResult outcome=rxEnabled
                ?notifier.sendWebhook(id,(String)claimed.get("recipient"),now())
                :new Notifier.DeliveryResult(false,"Receiver paused");
            tx.executeWithoutResult(s->{
                int updated;
                if(outcome.delivered()){
                    updated=db.update(
                        "UPDATE notifications SET status='DELIVERED',delivered=?,attempts=attempts+1,due=0,error=NULL WHERE incident=? AND status='PENDING' AND due=? AND attempts=?",
                        now(),id,leaseDue,n);
                    if(updated==1){
                        db.update("INSERT IGNORE INTO demo_inbox VALUES(?,?,?)",id,claimed.get("recipient"),now());
                        log.info("Webhook delivered incident={} attempt={}",id,n+1);
                    }
                }else{
                    boolean terminal=n>=3;
                    updated=db.update(
                        "UPDATE notifications SET status=?,error=?,attempts=attempts+1,due=? WHERE incident=? AND status='PENDING' AND due=? AND attempts=?",
                        terminal?"FAILED":"PENDING",truncate(outcome.error()),terminal?0L:retry(n),id,leaseDue,n);
                    if(updated==1){
                        log.warn("Webhook deferred incident={} attempt={} status={} error={}",id,n+1,terminal?"FAILED":"PENDING",outcome.error());
                    }
                }
                if(updated==1){
                    change("notification.updated",id);
                }else{
                    log.warn("Skipped stale webhook commit incident={} expectedDue={} expectedAttempts={}",id,leaseDue,n);
                }
            });
        }
    }

    private void deliverInDb(Long id,boolean rxEnabled){
        try{
            tx.executeWithoutResult(s->{
                var rows=db.queryForList(
                    "SELECT * FROM notifications WHERE incident=? AND status='PENDING' AND due<=? FOR UPDATE SKIP LOCKED",
                    id,now());
                if(rows.isEmpty())return;
                var job=rows.getFirst();
                int n=(int)job.get("attempts");
                if(rxEnabled){
                    db.update("INSERT IGNORE INTO demo_inbox VALUES(?,?,?)",id,job.get("recipient"),now());
                    db.update("UPDATE notifications SET status='DELIVERED',delivered=?,attempts=attempts+1,due=0,error=NULL WHERE incident=?",now(),id);
                    log.info("Notification delivered incident={} attempt={}",id,n+1);
                }else{
                    boolean terminal=n>=3;
                    db.update("UPDATE notifications SET status=?,error='Receiver paused',attempts=attempts+1,due=? WHERE incident=?",
                        terminal?"FAILED":"PENDING",terminal?0L:retry(n),id);
                    log.warn("Notification deferred incident={} attempt={} status={}",id,n+1,terminal?"FAILED":"PENDING");
                }
                change("notification.updated",id);
            });
        }catch(RuntimeException ex){
            log.error("Notification processing error incident={}",id,ex);
        }
    }
}
