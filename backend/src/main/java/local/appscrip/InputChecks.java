package local.appscrip;

import java.io.*;
import java.util.*;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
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
    static Map<String,Object> problem(int status,String message,Map<String,String> fields){
        return Map.of("code",HttpStatus.valueOf(status).name(),"message",message,
            "traceId",UUID.randomUUID().toString(),"fields",fields);
    }
    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<?> known(ResponseStatusException e){
        int status=e.getStatusCode().value();
        return ResponseEntity.status(status).body(problem(status,Objects.toString(e.getReason(),"Request failed"),Map.of()));
    }
    @ExceptionHandler(MethodArgumentNotValidException.class)
    ResponseEntity<?> fields(MethodArgumentNotValidException e){
        Map<String,String> errors=new TreeMap<>();
        e.getFieldErrors().forEach(f->errors.put(f.getField(),f.getDefaultMessage()));
        return ResponseEntity.badRequest().body(problem(400,"Check required fields.",errors));
    }
    @ExceptionHandler({HttpMessageNotReadableException.class,MethodArgumentTypeMismatchException.class})
    ResponseEntity<?> malformed(){
        return ResponseEntity.badRequest().body(problem(400,"Invalid request format.",Map.of()));
    }
}

@Component
class EventLimit extends OncePerRequestFilter {
    private final ObjectMapper json;
    EventLimit(ObjectMapper json){this.json=json;}
    protected boolean shouldNotFilter(HttpServletRequest req){
        return !req.getMethod().equals("POST") || !req.getServletPath().equals("/api/v1/events");
    }
    protected void doFilterInternal(HttpServletRequest req,HttpServletResponse res,FilterChain chain)
        throws ServletException,IOException {
        byte[] bytes=req.getInputStream().readNBytes(16385);
        if(bytes.length>16384){
            res.setStatus(413);
            res.setContentType("application/json");
            json.writeValue(res.getOutputStream(),InputChecks.problem(413,"Event exceeds 16 KB.",Map.of()));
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
