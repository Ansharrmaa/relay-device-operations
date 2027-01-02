package local.appscrip;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.springframework.context.annotation.*;
import org.springframework.core.env.Environment;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.userdetails.*;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;
import org.springframework.security.web.util.matcher.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.server.ResponseStatusException;

@Configuration(proxyBeanMethods=false)
@EnableMethodSecurity
class Access {
    static final String AUTH="/api/v1/auth";
    final boolean enabled;
    final boolean demo;
    final boolean trustProxyHeaders;
    private final Map<String,byte[]> envKeyHashes=new HashMap<>();
    private final List<UserDetails> accounts=new ArrayList<>();
    private final LoginThrottle throttle=new LoginThrottle();
    private volatile JdbcTemplate db;

    Access(Environment env) {
        enabled=env.getRequiredProperty("ops.auth.enabled",Boolean.class);
        demo=env.getRequiredProperty("ops.demo",Boolean.class);
        trustProxyHeaders=Boolean.TRUE.equals(env.getProperty("ops.trust-proxy-headers",Boolean.class,false));
        if(!enabled)return;
        var encoder=new BCryptPasswordEncoder();
        var used=new HashSet<String>();
        for(String role:List.of("VIEWER","OPERATOR","ADMIN")){
            String password=secret(env,"OPS_"+role+"_PASSWORD",used);
            accounts.add(User.withUsername(role.toLowerCase(Locale.ROOT))
                .password(encoder.encode(password)).roles(role).build());
        }
        for(String device:List.of("D1","D2","D3")){
            String raw=secret(env,"OPS_KEY_"+device,used);
            envKeyHashes.put(device,sha256Hex(raw).getBytes(StandardCharsets.UTF_8));
        }
    }

    static String sha256Hex(String value){
        try{
            byte[] digest=MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        }catch(NoSuchAlgorithmException ex){
            throw new IllegalStateException("SHA-256 unavailable",ex);
        }
    }

    private static String secret(Environment env,String name,Set<String> used){
        String value=env.getProperty(name,"");
        if(!value.matches("[!-~]{32,64}") || !used.add(value))
            throw new IllegalStateException(name+" must be a distinct 32-64 character credential.");
        return value;
    }

    void seedDeviceKeys(JdbcTemplate jdbc){
        this.db=jdbc;
        if(!enabled)return;
        long t=System.currentTimeMillis();
        for(var entry:envKeyHashes.entrySet()){
            jdbc.update("INSERT IGNORE INTO device_keys(device,key_hash,enabled,rotated) VALUES(?,?,true,?)",
                entry.getKey(),new String(entry.getValue(),StandardCharsets.UTF_8),t);
        }
    }

    void checkDevice(String device,HttpServletRequest request,boolean allowDemoSend){
        if(!enabled)return;
        String supplied=request.getHeader("X-Device-Key");
        if(allowDemoSend && demo && supplied==null && request.isUserInRole("ADMIN"))return;
        if(supplied==null || supplied.isEmpty())
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Device credentials required.");
        byte[] suppliedHash=sha256Hex(supplied).getBytes(StandardCharsets.UTF_8);
        byte[] expectedHash=null;
        if(db!=null){
            var rows=db.queryForList("SELECT key_hash,enabled FROM device_keys WHERE device=?",device);
            if(!rows.isEmpty()){
                if(!Boolean.TRUE.equals(rows.getFirst().get("enabled")))
                    throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Device credentials disabled.");
                expectedHash=((String)rows.getFirst().get("key_hash")).getBytes(StandardCharsets.UTF_8);
            }
        }
        if(expectedHash==null)expectedHash=envKeyHashes.get(device);
        if(expectedHash==null || !MessageDigest.isEqual(expectedHash,suppliedHash))
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED,"Device credentials required.");
    }

    @Bean
    UserDetailsService users(){
        return new InMemoryUserDetailsManager(accounts);
    }

    @Bean
    BCryptPasswordEncoder passwordEncoder(){return new BCryptPasswordEncoder();}

    private static void fail(ObjectMapper mapper,HttpServletResponse response,int code,String message) throws IOException {
        response.setStatus(code);
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);
        mapper.writeValue(response.getOutputStream(),InputChecks.problem(code,message,Map.of()));
    }

    static class LoginThrottle {
        private static final int MAX_FAILURES=5;
        private static final long WINDOW_MS=60_000L;
        static final int MAX_TRACKED_KEYS=2_048;
        private final Map<String,Deque<Long>> failures=new ConcurrentHashMap<>();

        boolean isBlocked(String key){
            long cutoff=System.currentTimeMillis()-WINDOW_MS;
            var q=failures.get(key);
            if(q==null)return false;
            synchronized(q){
                while(!q.isEmpty() && q.peekFirst()<cutoff)q.pollFirst();
                if(q.isEmpty()){failures.remove(key,q);return false;}
                return q.size()>=MAX_FAILURES;
            }
        }

        void recordFailure(String key){
            long now=System.currentTimeMillis(), cutoff=now-WINDOW_MS;
            if(!failures.containsKey(key) && failures.size()>=MAX_TRACKED_KEYS){
                pruneOrEvict(cutoff);
            }
            var q=failures.computeIfAbsent(key,k->new ArrayDeque<>());
            synchronized(q){
                while(!q.isEmpty() && q.peekFirst()<cutoff)q.pollFirst();
                q.addLast(now);
            }
        }

        private void pruneOrEvict(long cutoff){
            String oldestKey=null;
            long oldestTs=Long.MAX_VALUE;
            for(var entry:failures.entrySet()){
                var q=entry.getValue();
                synchronized(q){
                    while(!q.isEmpty() && q.peekFirst()<cutoff)q.pollFirst();
                    if(q.isEmpty()){
                        failures.remove(entry.getKey(),q);
                    }else{
                        long last=q.peekLast();
                        if(last<oldestTs){oldestTs=last;oldestKey=entry.getKey();}
                    }
                }
            }
            if(failures.size()>=MAX_TRACKED_KEYS && oldestKey!=null){
                failures.remove(oldestKey);
            }
        }

        int trackedKeys(){return failures.size();}

        void clear(String key){
            failures.remove(key);
        }
    }

    LoginThrottle loginThrottle(){return throttle;}

    static String resolveClientIp(HttpServletRequest req,boolean trustProxy){
        if(trustProxy){
            String realIp=req.getHeader("X-Real-IP");
            if(realIp!=null && !realIp.isBlank())return realIp.trim();
            String xff=req.getHeader("X-Forwarded-For");
            if(xff!=null && !xff.isBlank()){
                String[] parts=xff.split(",");
                String last=parts[parts.length-1].trim();
                if(!last.isEmpty())return last;
            }
        }
        return req.getRemoteAddr();
    }

    @Bean
    SecurityFilterChain security(HttpSecurity http,ObjectMapper mapper) throws Exception {
        var deviceWrites=new OrRequestMatcher(
            new AntPathRequestMatcher("/api/v1/events","POST"),
            new AntPathRequestMatcher("/api/v1/devices/*/heartbeat","POST"));
        http.requestCache(c->c.disable())
            .headers(h->h
                .frameOptions(f->f.deny())
                .contentTypeOptions(c->{})
                .referrerPolicy(r->r.policy(ReferrerPolicy.NO_REFERRER)))
            .exceptionHandling(e->e
                .authenticationEntryPoint((req,res,ex)->fail(mapper,res,401,"Sign in required."))
                .accessDeniedHandler((req,res,ex)->fail(mapper,res,403,"Permission or CSRF check failed.")))
            .authorizeHttpRequests(auth->{
                auth.requestMatchers("/actuator/health/readiness","/actuator/health/liveness",AUTH+"/session").permitAll()
                    .requestMatchers("/api/v1/operations/failures/**","/api/v1/operations/retries","/api/v1/operations/audit","/api/v1/operations/metrics").hasRole("ADMIN")
                    .requestMatchers(HttpMethod.GET,"/api/v1/devices/keys").hasRole("ADMIN")
                    .requestMatchers(HttpMethod.POST,"/api/v1/devices","/api/v1/devices/*/rotate-key","/api/v1/devices/*/enabled").hasRole("ADMIN");
                if(!enabled){
                    auth.anyRequest().permitAll();
                    return;
                }
                auth.requestMatchers(deviceWrites).permitAll()
                    .requestMatchers("/actuator/metrics/**","/actuator/info","/actuator/health").hasRole("ADMIN")
                    .requestMatchers("/api/v1/demo/**").hasRole("ADMIN")
                    .requestMatchers(HttpMethod.GET,"/api/v1/**").authenticated()
                    .requestMatchers(HttpMethod.POST,"/api/v1/incidents/*/*").hasAnyRole("OPERATOR","ADMIN")
                    .requestMatchers("/api/v1/rules","/api/v1/rules/**").hasRole("ADMIN")
                    .anyRequest().denyAll();
            });
        if(enabled){
            http.addFilterBefore(new OncePerRequestFilter(){
                protected boolean shouldNotFilter(HttpServletRequest req){
                    return !req.getMethod().equals("POST") || !req.getServletPath().equals(AUTH+"/login");
                }
                protected void doFilterInternal(HttpServletRequest req,HttpServletResponse res,FilterChain chain)
                    throws ServletException,IOException {
                    String key=Objects.toString(req.getParameter("username"),"").toLowerCase(Locale.ROOT)+"|"+resolveClientIp(req,trustProxyHeaders);
                    if(throttle.isBlocked(key)){
                        res.setHeader("Retry-After","30");
                        fail(mapper,res,429,"Too many failed sign-in attempts. Retry in 30 seconds.");
                        return;
                    }
                    chain.doFilter(req,res);
                }
            }, UsernamePasswordAuthenticationFilter.class);
            // Key-authenticated devices do not use cookies. Browser commands still need CSRF.
            http.csrf(c->c.ignoringRequestMatchers(new AndRequestMatcher(deviceWrites,
                    request->request.getHeader("X-Device-Key")!=null)))
                .formLogin(f->f.loginProcessingUrl(AUTH+"/login")
                    .successHandler((req,res,a)->{
                        throttle.clear(a.getName().toLowerCase(Locale.ROOT)+"|"+resolveClientIp(req,trustProxyHeaders));
                        res.setStatus(204);
                    })
                    .failureHandler((req,res,ex)->{
                        String key=Objects.toString(req.getParameter("username"),"").toLowerCase(Locale.ROOT)+"|"+resolveClientIp(req,trustProxyHeaders);
                        throttle.recordFailure(key);
                        fail(mapper,res,401,"Invalid username or password.");
                    })
                    .permitAll())
                .logout(l->l.logoutUrl(AUTH+"/logout").invalidateHttpSession(true)
                    .deleteCookies("JSESSIONID").logoutSuccessHandler((req,res,a)->res.setStatus(204)));
        } else {
            // Compatibility mode is for the private demo. There is no login or admin recovery access.
            http.csrf(c->c.disable()).logout(l->l.disable());
        }
        return http.build();
    }
}

@RestController
class SessionApi {
    private final Access access;
    SessionApi(Access access){this.access=access;}

    @GetMapping(Access.AUTH+"/session")
    Object session(HttpServletRequest request){
        if(!access.enabled)return Map.of("enabled",false,"role","DEMO");
        CsrfToken csrf=(CsrfToken)request.getAttribute(CsrfToken.class.getName());
        var user=request.getUserPrincipal();
        String role=request.isUserInRole("ADMIN")?"ADMIN":request.isUserInRole("OPERATOR")?"OPERATOR":
            request.isUserInRole("VIEWER")?"VIEWER":"";
        return Map.of("enabled",true,"username",user==null?"":user.getName(),"role",role,
                      "csrf",csrf.getToken());
    }
}
