package local.appscrip;

import java.util.*;
import java.util.concurrent.*;
import java.util.stream.Collectors;
import jakarta.annotation.PreDestroy;
import java.math.BigDecimal;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@Component
class Worker {
    private static final Logger log = LoggerFactory.getLogger(Worker.class);
    final JdbcTemplate db;
    final TransactionTemplate tx;
    @Value("${ops.worker}") boolean enabled;
    volatile boolean receiver=true;
    volatile long lastRun;
    // The JDBC pool also serves interactive requests. Reserve most connections for them.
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
    Worker(JdbcTemplate db,TransactionTemplate tx){this.db=db;this.tx=tx;}
    long now(){return System.currentTimeMillis();}
    void change(String kind,Object id){
        db.update("INSERT INTO change_log(kind,entity,created) VALUES(?,?,?)",kind,id,now());
    }
    long key(){return db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);}
    long retry(int attempts){return now()+switch(attempts){case 0->1000;case 1->5000;default->30000;};}

    private static String truncate(String text){
        return text.length()<=250?text:text.substring(0,250);
    }

    // Each short transaction owns the device row before the sample row to match Api.accept lock order.
    @Scheduled(fixedDelay=300,initialDelay=1500)
    void process(){
        if(!enabled)return;
        // Don't sleep between full batches when replay has built up a backlog.
        for(int round=0;round<4;round++){
            lastRun=now();
            var batch=db.queryForList("SELECT id,device FROM samples WHERE status='PENDING' AND due<=? ORDER BY received,id LIMIT 32",now());
            if(batch.isEmpty())return;
            var groups=batch.stream().collect(Collectors.groupingBy(item->(String)item.get("device")));
            var tasks=groups.values().stream().map(items->CompletableFuture.runAsync(
                ()->processDevice(items),evaluators)).toArray(CompletableFuture[]::new);
            CompletableFuture.allOf(tasks).join();
            if(batch.size()<32)return;
        }
    }

    // Each device keeps receipt order within a batch. A failed row rolls back independently.
    private void processDevice(List<Map<String,Object>> batch){
        for(var item:batch){
            Object id=item.get("id");
            String device=(String)item.get("device");
            try{tx.executeWithoutResult(s->evaluate(id,device));}
            catch(RuntimeException ex){
                log.error("Processing failed event={} device={}",id,device,ex);
                // Database exceptions may contain raw SQL. Keep details in the server log.
                String summary="Processing failed ("+ex.getClass().getSimpleName()+")";
                try{
                    tx.executeWithoutResult(s->{
                        // Consistent fleet -> samples lock order prevents AB-BA deadlocks with Api.accept.
                        db.queryForList("SELECT id FROM fleet WHERE id=? FOR UPDATE",device);
                        var row=db.queryForList("SELECT attempts FROM samples WHERE id=? AND status='PENDING' FOR UPDATE",id);
                        if(row.isEmpty())return;
                        int n=(int)row.getFirst().get("attempts");
                        boolean terminal=n>=3;
                        db.update("UPDATE samples SET reason=?,attempts=attempts+1,status=?,due=? WHERE id=? AND status='PENDING'",
                            summary,terminal?"FAILED":"PENDING",terminal?0L:retry(n),id);
                        if(terminal){
                            log.error("Event exhausted retries event={} device={} attempts={}",id,device,n+1);
                            change("event.failed",id);
                        }
                    });
                }catch(RuntimeException secondary){
                    log.error("Failed to record retry state event={} device={}",id,device,secondary);
                }
            }
        }
    }

    void evaluate(Object id,String device){
        db.queryForMap("SELECT id FROM fleet WHERE id=? FOR UPDATE",device);
        var pending=db.queryForList("SELECT * FROM samples WHERE id=? AND status='PENDING' FOR UPDATE",id);
        if(pending.isEmpty())return;
        var event=pending.getFirst();
        String kind=(String)event.get("kind");
        long captured=(long)event.get("captured"),received=(long)event.get("received");

        var previous=db.queryForList("SELECT s.captured,s.id FROM latest_readings l JOIN samples s ON s.id=l.sample WHERE l.device=? AND l.kind=?",device,kind);
        boolean latest=previous.isEmpty() || captured>(long)previous.getFirst().get("captured") ||
            (captured==(long)previous.getFirst().get("captured") && id.toString().compareTo(previous.getFirst().get("id").toString())>0);
        if(latest)db.update("INSERT INTO latest_readings VALUES(?,?,?) ON DUPLICATE KEY UPDATE sample=?",device,kind,id,id);
        List<String> reasons=new ArrayList<>();
        if(!latest || received-captured>60000)reasons.add("History only");
        else {
            var rules=db.queryForList("""
                SELECT * FROM rule_versions WHERE enabled=true AND metric=? AND (device IS NULL OR device=?)
                AND starts<=? AND (ends IS NULL OR ends>?)
                """,kind,device,received,received);
            for(var r:rules){
                BigDecimal value=(BigDecimal)event.get("reading");
                boolean match;
                if("NAMED_EVENT".equals(r.get("kind"))){
                    match=value.signum()>0;
                }else{
                    BigDecimal threshold=(BigDecimal)r.get("threshold");
                    String cmp=(String)r.get("comparison");
                    if(threshold==null || (!"GT".equals(cmp) && !"LT".equals(cmp))){
                        log.warn("Skipping invalid rule rule={} version={} device={}",r.get("rule_id"),r.get("version"),device);
                        continue;
                    }
                    match=value.compareTo(threshold)==("GT".equals(cmp)?1:-1);
                }
                reasons.add(decide(device,id,received,r,match,null));
            }
        }
        if(reasons.isEmpty())reasons.add("No applicable rule");
        String result=truncate(String.join(", ",reasons));
        db.update("UPDATE samples SET attempts=attempts+1,processed=?,status='COMPLETED',reason=? WHERE id=?",now(),result,id);
        change("event.processed",id);
    }

    String decide(String device,Object sample,long receipt,Map<String,Object> rule,boolean match,Long contact){
        Object rid=rule.get("rule_id"),version=rule.get("version");
        Long incident=null;
        String result="No match";
        if(match){
            boolean closed=db.queryForObject("SELECT COUNT(*) FROM cases_log WHERE device=? AND rule_id=? AND resolved>=?",Long.class,device,rid,receipt)>0;
            var active=db.queryForList("SELECT incident FROM active_incidents WHERE device=? AND rule_id=? FOR UPDATE",Long.class,device,rid);
            if(closed){
                result="Suppressed after closure";
            }else if(active.isEmpty()){
                db.update("INSERT INTO cases_log(device,rule_id,opening_version,opened) VALUES(?,?,?,?)",device,rid,version,now());
                incident=key();
                db.update("INSERT INTO active_incidents VALUES(?,?,?)",device,rid,incident);
                db.update("INSERT INTO notifications(incident,recipient) VALUES(?,?)",incident,rule.get("recipient"));
                result="Opened";
            }else{
                incident=active.getFirst();
                db.update("UPDATE cases_log SET revision=revision+1 WHERE id=?",incident);
                result="Grouped";
            }
            log.info("Decision event={} device={} rule={} version={} outcome={} incident={}",sample,device,rid,version,result,incident);
        }
        db.update("INSERT INTO decisions(device,sample,rule_id,version,reason,checked,last_contact) VALUES(?,?,?,?,?,?,?)",
            device,sample,rid,version,result,now(),contact);
        if(incident!=null){
            db.update("INSERT INTO links VALUES(?,?)",incident,key());
            change("incident.updated",incident);
        }
        return result;
    }

    @Scheduled(fixedDelay=5000,initialDelay=2500)
    void scan(){
        if(!enabled)return;
        for(String id:db.queryForList("SELECT id FROM fleet WHERE contact IS NOT NULL",String.class)){
            tx.executeWithoutResult(s->{
                Long contact=db.queryForObject("SELECT contact FROM fleet WHERE id=? FOR UPDATE",Long.class,id);
                if(contact==null)return;
                var rules=db.queryForList("""
                    SELECT * FROM rule_versions WHERE ends IS NULL AND enabled=true AND kind='INACTIVITY'
                    AND (device IS NULL OR device=?) AND seconds*1000<=?
                    """,id,now()-contact);
                for(var rule:rules){
                    Object rid=rule.get("rule_id");
                    if(!db.queryForList("SELECT 1 FROM outage_markers WHERE device=? AND rule_id=? AND contact=?",id,rid,contact).isEmpty())continue;
                    db.update("INSERT INTO outage_markers VALUES(?,?,?) ON DUPLICATE KEY UPDATE contact=?",id,rid,contact,contact);
                    decide(id,null,now(),rule,true,contact);
                }
            });
        }
    }

    @Scheduled(fixedDelay=500,initialDelay=2000)
    void notifyInbox(){
        if(!enabled)return;
        var ids=db.queryForList(
            "SELECT incident FROM notifications WHERE status='PENDING' AND due<=? ORDER BY due,incident LIMIT 20",
            Long.class,now());
        // Process each notification in its own short transaction so one failure never rolls back others.
        for(Long id:ids){
            try{
                tx.executeWithoutResult(s->{
                    var rows=db.queryForList(
                        "SELECT * FROM notifications WHERE incident=? AND status='PENDING' AND due<=? FOR UPDATE SKIP LOCKED",
                        id,now());
                    if(rows.isEmpty())return;
                    var job=rows.getFirst();
                    int n=(int)job.get("attempts");
                    if(receiver){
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
}
