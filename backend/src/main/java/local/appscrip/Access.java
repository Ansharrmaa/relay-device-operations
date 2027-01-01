package local.appscrip;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.*;
import org.springframework.context.annotation.*;
import org.springframework.core.env.Environment;
import org.springframework.http.*;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.userdetails.*;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.web.util.matcher.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

@Configuration(proxyBeanMethods=false)
@EnableMethodSecurity
class Access {
    static final String AUTH="/api/v1/auth";
    final boolean enabled;
    final boolean demo;
    private final Map<String,byte[]> keys=new HashMap<>();
    private final List<UserDetails> accounts=new ArrayList<>();

    Access(Environment env) {
        enabled=env.getRequiredProperty("ops.auth.enabled",Boolean.class);
        demo=env.getRequiredProperty("ops.demo",Boolean.class);
        if(!enabled)return;
        var encoder=new BCryptPasswordEncoder();
        var used=new HashSet<String>();
        for(String role:List.of("VIEWER","OPERATOR","ADMIN")){
            String password=secret(env,"OPS_"+role+"_PASSWORD",used);
            accounts.add(User.withUsername(role.toLowerCase(Locale.ROOT))
                .password(encoder.encode(password)).roles(role).build());
        }
        for(String device:List.of("D1","D2","D3")){
            keys.put(device,secret(env,"OPS_KEY_"+device,used).getBytes(StandardCharsets.UTF_8));
        }
    }

    private static String secret(Environment env,String name,Set<String> used){
        String value=env.getProperty(name,"");
        if(!value.matches("[!-~]{32,64}") || !used.add(value))
            throw new IllegalStateException(name+" must be a distinct 32-64 character credential.");
        return value;
    }

    void checkDevice(String device,HttpServletRequest request,boolean allowDemoSend){
        if(!enabled)return;
        String supplied=request.getHeader("X-Device-Key");
        if(allowDemoSend && demo && supplied==null && request.isUserInRole("ADMIN"))return;
        byte[] expected=keys.get(device);
        if(expected==null || supplied==null || !MessageDigest.isEqual(expected,supplied.getBytes(StandardCharsets.UTF_8)))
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
                    .requestMatchers("/api/v1/operations/failures/**","/api/v1/operations/retries").hasRole("ADMIN");
                if(!enabled){
                    auth.anyRequest().permitAll();
                    return;
                }
                auth.requestMatchers(deviceWrites).permitAll()
                    .requestMatchers("/api/v1/demo/**").hasRole("ADMIN")
                    .requestMatchers(HttpMethod.GET,"/api/v1/**").authenticated()
                    .requestMatchers(HttpMethod.POST,"/api/v1/incidents/*/*").hasAnyRole("OPERATOR","ADMIN")
                    .requestMatchers("/api/v1/rules","/api/v1/rules/**").hasRole("ADMIN")
                    .anyRequest().denyAll();
            });
        if(enabled){
            // Key-authenticated devices do not use cookies. Browser commands still need CSRF.
            http.csrf(c->c.ignoringRequestMatchers(new AndRequestMatcher(deviceWrites,
                    request->request.getHeader("X-Device-Key")!=null)))
                .formLogin(f->f.loginProcessingUrl(AUTH+"/login")
                    .successHandler((req,res,a)->res.setStatus(204))
                    .failureHandler((req,res,ex)->fail(mapper,res,401,"Invalid username or password."))
                    .permitAll())
                .logout(l->l.logoutUrl(AUTH+"/logout").invalidateHttpSession(true)
                    .deleteCookies("JSESSIONID").logoutSuccessHandler((req,res,a)->res.setStatus(204)));
        } else {
            // Compatibility mode is for the private demo. There is no login or recovery access.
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
