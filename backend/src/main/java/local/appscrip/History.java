package local.appscrip;

import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1")
class History {
    private final JdbcTemplate db;
    History(JdbcTemplate db){this.db=db;}

    record Page(List<Map<String,Object>> items, String nextCursor, long serverTime){}

    @GetMapping("/history/{collection}")
    Page page(@PathVariable String collection, @RequestParam(defaultValue="") String deviceId,
              @RequestParam(defaultValue="") String state, @RequestParam(defaultValue="") String cursor,
              @RequestParam(defaultValue="25") int limit) {
        boolean events=collection.equals("events");
        if(!events && !collection.equals("incidents"))throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        if(limit<1||limit>100||
           (!deviceId.isEmpty() && (!deviceId.matches("[a-zA-Z0-9_-]{1,40}") ||
               db.queryForObject("SELECT COUNT(*) FROM fleet WHERE id=?",Long.class,deviceId)==0))||
           (!state.isEmpty() && (events || !Set.of("OPEN","ACKNOWLEDGED","RESOLVED").contains(state))))
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_ENTITY,"Check device, state and limit (1–100).");
        String time=events?"received":"opened";
        String sql=events?"SELECT c.* FROM samples c WHERE 1=1":"""
            SELECT c.*,r.name,n.status delivery,n.error,COALESCE(lc.matches,0) matches
            FROM cases_log c JOIN rule_versions r ON r.rule_id=c.rule_id AND r.version=c.opening_version
            LEFT JOIN notifications n ON n.incident=c.id
            LEFT JOIN (SELECT incident,COUNT(*) AS matches FROM links GROUP BY incident) lc ON lc.incident=c.id
            WHERE 1=1
            """;
        List<Object> values=new ArrayList<>();
        if(!deviceId.isEmpty()){sql+=" AND c.device=?";values.add(deviceId);}
        if(!state.isEmpty()){sql+=" AND c.state=?";values.add(state);}
        if(!cursor.isEmpty()){
            try{
                if(!cursor.matches("[0-9]{1,19}:[a-zA-Z0-9_-]{1,40}"))throw new NumberFormatException();
                var parts=cursor.split(":");
                sql+=" AND (c."+time+",c.id)<(?,?)";
                values.add(Long.parseLong(parts[0]));
                values.add(events?parts[1]:Long.valueOf(parts[1]));
            }catch(NumberFormatException bad){throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"Invalid cursor.");}
        }
        values.add(limit+1);
        var rows=db.queryForList(sql+" ORDER BY c."+time+" DESC,c.id DESC LIMIT ?",values.toArray());
        String next=null;
        if(rows.size()>limit){
            rows.removeLast();
            var last=rows.getLast();
            next=last.get(time)+":"+last.get("id");
        }
        return new Page(rows,next,System.currentTimeMillis());
    }

    @GetMapping("/rules/{id}")
    Map<String,Object> rule(@PathVariable long id,@RequestParam(required=false) Integer version){
        var result=db.queryForList("SELECT * FROM rule_versions WHERE rule_id=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1",id,version,version);
        if(result.isEmpty())throw new ResponseStatusException(HttpStatus.NOT_FOUND,"Rule version not found.");
        return result.getFirst();
    }
}
