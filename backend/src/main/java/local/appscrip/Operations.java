package local.appscrip;

import org.springframework.boot.*;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

@SpringBootApplication
@EnableScheduling
public class Operations implements ApplicationRunner {
    public static void main(String[] args){ SpringApplication.run(Operations.class,args); }
    private final JdbcTemplate db;
    Operations(JdbcTemplate db){this.db=db;}

    private void ensureIndex(String table, String name, String columns){
        var found=db.queryForObject(
            "SELECT COUNT(*) FROM information_schema.statistics WHERE table_schema=database() AND table_name=? AND index_name=?",
            Long.class, table, name);
        if(found==null || found==0){
            db.execute("CREATE INDEX "+name+" ON "+table+"("+columns+")");
        }
    }

    @Transactional
    public void run(ApplicationArguments args){
        ensureIndex("samples","idx_samples_device_received_id","device,received,id");
        ensureIndex("samples","idx_samples_queue","status,received,id");
        ensureIndex("notifications","idx_notifications_queue","status,due,incident");
        ensureIndex("cases_log","idx_cases_state","state");
        ensureIndex("cases_log","idx_cases_opened_id","opened,id");
        if(!db.queryForList("SELECT 1 FROM install_history WHERE version=2").isEmpty()) return;
        db.update("INSERT INTO install_history VALUES(2,?)",System.currentTimeMillis());
        if(db.queryForObject("SELECT COUNT(*) FROM rules WHERE id=1",Long.class)==0){
            db.update("INSERT INTO rules VALUES(1,0)");
            db.update("INSERT INTO rule_versions VALUES(1,1,'High temperature',NULL,'THRESHOLD','temperature','GT',80,NULL,'Asha',true,0,NULL)");
        }
        if(db.queryForList("SELECT 1 FROM information_schema.tables WHERE table_schema=database() AND table_name='devices'").isEmpty()){
            db.update("INSERT IGNORE INTO fleet(id,site) VALUES ('D1','Delhi'),('D2','Mumbai'),('D3','Pune')");
            return;
        }
        db.update("INSERT INTO fleet(id,site,contact) SELECT id,site,last_contact FROM devices");
        db.update("""
            INSERT INTO samples(id,device,kind,reading,captured,received,replay,status,reason)
            SELECT id,device,'temperature',temperature,captured,received,false,'COMPLETED',decision FROM events
            """);
        db.update("INSERT INTO latest_readings SELECT id,'temperature',latest_id FROM devices WHERE latest_id IS NOT NULL");
        db.update("INSERT INTO cases_log SELECT id,device,1,1,state,opened,acknowledged,resolved,1 FROM incidents");
        db.update("INSERT INTO active_incidents SELECT device,1,id FROM incidents WHERE state<>'RESOLVED'");
        db.update("INSERT INTO decisions(device,sample,rule_id,version,reason) SELECT device,id,1,1,decision FROM events");
        db.update("INSERT INTO links SELECT e.incident,d.id FROM evidence e JOIN decisions d ON e.event_id=d.sample");
        db.update("INSERT INTO actions SELECT id,'ACKNOWLEDGED','Unknown (imported)',NULL,acknowledged FROM incidents WHERE acknowledged IS NOT NULL");
        db.update("INSERT INTO actions SELECT id,'RESOLVED','Unknown (imported)',NULL,resolved FROM incidents WHERE resolved IS NOT NULL");
        for(String pair:new String[]{"events samples","incidents cases_log","evidence links","devices fleet"}){
            String[] names=pair.split(" ");
            if(!db.queryForObject("SELECT COUNT(*) FROM "+names[0],Long.class).equals(
                db.queryForObject("SELECT COUNT(*) FROM "+names[1],Long.class))) throw new IllegalStateException("Import mismatch: "+pair);
        }
    }
}
