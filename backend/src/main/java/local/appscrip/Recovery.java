package local.appscrip;

import java.security.Principal;
import java.sql.PreparedStatement;
import java.sql.Statement;
import java.util.List;
import java.util.Map;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.support.GeneratedKeyHolder;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/operations")
@PreAuthorize("hasRole('ADMIN')")
class Recovery {
    private static final Logger log = LoggerFactory.getLogger(Recovery.class);
    private final JdbcTemplate db;
    private final Worker worker;

    Recovery(JdbcTemplate db, Worker worker) {
        this.db=db;
        this.worker=worker;
    }

    record Retry(@NotNull @PositiveOrZero Long expectedVersion,
                 @NotBlank @Size(max=300) String reason) {}

    private static boolean eventQueue(String queue) {
        return switch(queue) {
            case "events" -> true;
            case "notifications" -> false;
            default -> throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Unknown queue.");
        };
    }

    private static int size(int limit) {
        if(limit<1 || limit>100)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Use a limit from 1 to 100.");
        return limit;
    }

    private static Object key(boolean event,String id) {
        if(event && id.matches("[a-zA-Z0-9_-]{1,40}"))return id;
        if(!event && id.matches("[1-9][0-9]{0,18}")){
            try { return Long.valueOf(id); } catch(NumberFormatException ignored) {}
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid job ID.");
    }

    @GetMapping("/failures/{queue}")
    List<Map<String,Object>> failures(@PathVariable String queue,
            @RequestParam(defaultValue="") String after, @RequestParam(defaultValue="25") int limit) {
        boolean event=eventQueue(queue);
        Object cursor=after.isEmpty()?(event?"":0L):key(event,after);
        if(event)return db.queryForList("""
            SELECT s.id,s.device,s.attempts,s.reason AS error,s.received AS created,
              COALESCE((SELECT MAX(a.id) FROM retry_audit a
                WHERE a.queue='events' AND a.job_id=s.id),0) AS version
            FROM samples s WHERE s.status='FAILED' AND s.id>? ORDER BY s.id LIMIT ?
            """,cursor,size(limit));
        return db.queryForList("""
            SELECT n.incident AS id,c.device,n.attempts,n.error,c.opened AS created,
              COALESCE((SELECT MAX(a.id) FROM retry_audit a
                WHERE a.queue='notifications' AND a.job_id=CAST(n.incident AS CHAR)),0) AS version
            FROM notifications n JOIN cases_log c ON c.id=n.incident
            WHERE n.status='FAILED' AND n.incident>? ORDER BY n.incident LIMIT ?
            """,cursor,size(limit));
    }

    @GetMapping("/retries")
    List<Map<String,Object>> history(@RequestParam(defaultValue="25") int limit,
            @RequestParam(required=false) Long before) {
        if(before!=null && before<1)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Use a positive history cursor.");
        return db.queryForList("""
            SELECT id,queue,job_id AS jobId,previous_attempts AS previousAttempts,
                   previous_error AS previousError,actor,note AS reason,requested
            FROM retry_audit WHERE id<? ORDER BY id DESC LIMIT ?
            """,before==null?Long.MAX_VALUE:before,size(limit));
    }

    @PostMapping("/failures/{queue}/{id}/retry")
    @ResponseStatus(HttpStatus.ACCEPTED)
    @Transactional(isolation=Isolation.READ_COMMITTED)
    Map<String,Object> retry(@PathVariable String queue, @PathVariable String id,
                            @Valid @RequestBody Retry body, Principal actor) {
        boolean event=eventQueue(queue);
        Object job=key(event,id);
        var rows=db.queryForList(event
            ?"SELECT status,attempts,reason AS error FROM samples WHERE id=? FOR UPDATE"
            :"SELECT status,attempts,error FROM notifications WHERE incident=? FOR UPDATE",job);
        if(rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Job not found.");
        var row=rows.getFirst();
        if(!"FAILED".equals(row.get("status")))throw conflict();
        Long last=db.queryForObject(
            "SELECT COALESCE(MAX(id),0) FROM retry_audit WHERE queue=? AND job_id=?",Long.class,queue,id);
        if(!body.expectedVersion().equals(last))throw conflict();
        if(!event && !worker.isReceiverEnabled())
            throw new ResponseStatusException(HttpStatus.CONFLICT,"Restore the receiver before retrying.");

        int changed=db.update(event
            ?"UPDATE samples SET attempts=0,status='PENDING',reason=NULL,due=0 WHERE id=? AND status='FAILED' AND processed IS NULL"
            :"UPDATE notifications SET attempts=0,status='PENDING',error=NULL,due=0 WHERE incident=? AND status='FAILED' AND delivered IS NULL",
            job);
        if(changed!=1)throw conflict();
        var keys=new GeneratedKeyHolder();
        db.update(con->{
            PreparedStatement ps=con.prepareStatement("""
                INSERT INTO retry_audit(queue,job_id,previous_attempts,previous_error,actor,note,requested)
                VALUES(?,?,?,?,?,?,?)
                """,Statement.RETURN_GENERATED_KEYS);
            ps.setString(1,queue);
            ps.setString(2,id);
            ps.setObject(3,row.get("attempts"));
            ps.setObject(4,row.get("error"));
            ps.setString(5,actor.getName());
            ps.setString(6,body.reason().strip());
            ps.setLong(7,worker.now());
            return ps;
        },keys);
        long version=keys.getKey().longValue();
        worker.change(event?"event.requeued":"notification.requeued",job);
        log.info("Manual retry queued queue={} job={} actor={} version={} previousAttempts={}",queue,id,actor.getName(),version,row.get("attempts"));
        return Map.of("id",job,"queue",queue,"status","PENDING","version",version);
    }

    private static ResponseStatusException conflict() {
        return new ResponseStatusException(HttpStatus.CONFLICT,"Job changed or is no longer failed. Refresh failures.");
    }
}
