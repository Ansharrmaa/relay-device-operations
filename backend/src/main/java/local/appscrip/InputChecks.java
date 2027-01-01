package local.appscrip;

import java.io.*;
import java.util.*;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.*;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import com.fasterxml.jackson.databind.ObjectMapper;

@RestControllerAdvice
class InputChecks {
    private static final Logger log = LoggerFactory.getLogger(InputChecks.class);

    static String currentTraceId(){
        String id=MDC.get("traceId");
        return (id!=null && !id.isBlank())?id:UUID.randomUUID().toString();
    }

    static Map<String,Object> problem(int status,String message,Map<String,String> fields){
        return Map.of("code",HttpStatus.valueOf(status).name(),"message",message,
            "traceId",currentTraceId(),"fields",fields);
    }
    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<?> known(ResponseStatusException e){
        int status=e.getStatusCode().value();
        return ResponseEntity.status(status).body(problem(status,Objects.toString(e.getReason(),"Request failed"),Map.of()));
    }
    @ExceptionHandler(MethodArgumentNotValidException.class)
    ResponseEntity<?> fields(MethodArgumentNotValidException e){
        Map<String,String> errors=new TreeMap<>();
        e.getFieldErrors().forEach(f->errors.merge(
            f.getField(),
            Objects.toString(f.getDefaultMessage(),"invalid"),
            (a,b)->a+"; "+b));
        return ResponseEntity.badRequest().body(problem(400,"Check required fields.",errors));
    }
    @ExceptionHandler({HttpMessageNotReadableException.class,MethodArgumentTypeMismatchException.class})
    ResponseEntity<?> malformed(){
        return ResponseEntity.badRequest().body(problem(400,"Invalid request format.",Map.of()));
    }
    @ExceptionHandler(AccessDeniedException.class)
    ResponseEntity<?> denied(AccessDeniedException e){
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(problem(403,"Permission denied.",Map.of()));
    }
    @ExceptionHandler(CannotAcquireLockException.class)
    ResponseEntity<?> contention(CannotAcquireLockException e){
        var body=problem(503,"Temporary database lock contention. Please retry.",Map.of());
        log.warn("Lock contention traceId={}",body.get("traceId"),e);
        return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(body);
    }
    @ExceptionHandler(Exception.class)
    ResponseEntity<?> unexpected(Exception e){
        var body=problem(500,"Unexpected server error.",Map.of());
        log.error("Unhandled error traceId={}",body.get("traceId"),e);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(body);
    }
}

@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
class CorrelationFilter extends OncePerRequestFilter {
    static final String HEADER = "X-Request-Id";

    @Override
    protected void doFilterInternal(HttpServletRequest req,HttpServletResponse res,FilterChain chain)
        throws ServletException,IOException {
        String incoming=req.getHeader(HEADER);
        String traceId=(incoming!=null && incoming.matches("[a-zA-Z0-9_-]{1,64}"))
            ?incoming
            :UUID.randomUUID().toString();
        MDC.put("traceId",traceId);
        res.setHeader(HEADER,traceId);
        try{
            chain.doFilter(req,res);
        }finally{
            MDC.remove("traceId");
        }
    }
}

@Component
class EventLimit extends OncePerRequestFilter {
    private static final int EVENT_MAX_BYTES = 16384;
    private static final int DEFAULT_WRITE_MAX_BYTES = 65536;
    private final ObjectMapper json;
    EventLimit(ObjectMapper json){this.json=json;}
    protected boolean shouldNotFilter(HttpServletRequest req){
        String method=req.getMethod();
        if(!method.equals("POST") && !method.equals("PATCH")) return true;
        return !req.getServletPath().startsWith("/api/v1/");
    }
    protected void doFilterInternal(HttpServletRequest req,HttpServletResponse res,FilterChain chain)
        throws ServletException,IOException {
        boolean isEvent=req.getMethod().equals("POST") && req.getServletPath().equals("/api/v1/events");
        int limit=isEvent?EVENT_MAX_BYTES:DEFAULT_WRITE_MAX_BYTES;
        byte[] bytes=req.getInputStream().readNBytes(limit+1);
        if(bytes.length>limit){
            res.setStatus(413);
            res.setContentType("application/json");
            String msg=isEvent?"Event exceeds 16 KB.":"Request body exceeds 64 KB.";
            json.writeValue(res.getOutputStream(),InputChecks.problem(413,msg,Map.of()));
            return;
        }
        chain.doFilter(new HttpServletRequestWrapper(req){
            public ServletInputStream getInputStream(){
                var input=new ByteArrayInputStream(bytes);
                return new ServletInputStream(){
                    public int read(){return input.read();}
                    public int read(byte[] b,int off,int len){return input.read(b,off,len);}
                    public boolean isFinished(){return input.available()==0;}
                    public boolean isReady(){return true;}
                    public void setReadListener(ReadListener listener){throw new UnsupportedOperationException();}
                };
            }
        },res);
    }
}
