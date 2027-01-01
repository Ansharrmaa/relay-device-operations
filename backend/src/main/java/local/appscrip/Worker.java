package local.appscrip;

import java.util.*;
import java.math.BigDecimal;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.slf4j.LoggerFactory;

@Component
class Worker {
    final JdbcTemplate db;
    final TransactionTemplate tx;
    @Value("${ops.worker}") boolean enabled;
    volatile boolean receiver=true;
    volatile long lastRun;
    Worker(JdbcTemplate db,TransactionTemplate tx){this.db=db;this.tx=tx;}
    long now(){return System.currentTimeMillis();}
    void change(String kind,Object id){
        db.update("INSERT INTO change_log(kind,entity,created) VALUES(?,?,?)",kind,id,now());
    }
    long key(){return db.queryForObject("SELECT LAST_INSERT_ID()",Long.class);}
    long retry(int attempts){return now()+switch(attempts){case 0->1000;case 1->5000;default->30000;};}

    // Each short transaction owns the pending row. A crash releases its lock and rolls back all effects.
    @Scheduled(fixedDelay=300,initialDelay=1500)
    void process(){
        if(!enabled)return;
        lastRun=now();
        var batch=db.queryForList("SELECT id,attempts,device FROM samples WHERE status='PENDING' AND due<=? ORDER BY received,id LIMIT 32",now());
        for(var item:batch){
            Object id=item.get("id");
            try{tx.executeWithoutResult(s->evaluate(id,(String)item.get("device")));}
            catch(RuntimeException ex){
                LoggerFactory.getLogger(Worker.class).error("Processing failed for {}",id,ex);
                int n=(int)item.get("attempts");
                db.update("UPDATE samples SET reason='Processing error',attempts=attempts+1,status=?,due=? WHERE id=? AND status='PENDING'",
                    n>=3?"FAILED":"PENDING",retry(n),id);
            }
        }
    }

    void evaluate(Object id,String device){
        db.queryForMap("SELECT * FROM fleet WHERE id=? FOR UPDATE",device);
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
                boolean match="NAMED_EVENT".equals(r.get("kind"))?value.signum()>0:
                    value.compareTo((BigDecimal)r.get("threshold"))==("GT".equals(r.get("comparison"))?1:-1);
                reasons.add(decide(device,id,received,r,match,null));
            }
        }
        if(reasons.isEmpty())reasons.add("No applicable rule");
        String result=String.join(", ",reasons);
        db.update("UPDATE samples SET attempts=attempts+1,processed=?,status='COMPLETED',reason=? WHERE id=?",now(),result.substring(0,Math.min(250,result.length())),id);
        change("event.processed",id);
    }

    String decide(String device,Object sample,long receipt,Map<String,Object> rule,boolean match,Long contact){
        Object rid=rule.get("rule_id"),version=rule.get("version");
        Long incident=null;
        String result="No match";
        if(match){
            boolean closed=db.queryForObject("SELECT COUNT(*) FROM cases_log WHERE device=? AND rule_id=? AND resolved>=?",Long.class,device,rid,receipt)>0;
            var active=db.queryForList("SELECT incident FROM active_incidents WHERE device=? AND rule_id=? FOR UPDATE",Long.class,device,rid);
            if(closed)result="Suppressed after closure";
            else if(active.isEmpty()){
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
        tx.executeWithoutResult(s->{
            var jobs=db.queryForList("SELECT * FROM notifications WHERE status='PENDING' AND due<=? LIMIT 20 FOR UPDATE SKIP LOCKED",now());
            for(var job:jobs){
                Object id=job.get("incident");
                int n=(int)job.get("attempts");
                if(receiver){
                    db.update("INSERT IGNORE INTO demo_inbox VALUES(?,?,?)",id,job.get("recipient"),now());
                    db.update("UPDATE notifications SET status='DELIVERED',delivered=?,attempts=attempts+1,error=NULL WHERE incident=?",now(),id);
                }else db.update("UPDATE notifications SET status=?,error='Receiver paused',attempts=attempts+1,due=? WHERE incident=?",n>=3?"FAILED":"PENDING",retry(n),id);
                change("notification.updated",id);
            }
        });
    }
}

