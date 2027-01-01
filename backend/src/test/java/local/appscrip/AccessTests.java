package local.appscrip;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;

class AccessTests {
    private MockEnvironment settings() {
        var env = new MockEnvironment().withProperty("ops.auth.enabled","true").withProperty("ops.demo","false");
        for(String key:new String[]{"ADMIN_PASSWORD","OPERATOR_PASSWORD","VIEWER_PASSWORD","KEY_D1","KEY_D2","KEY_D3"})
            env.setProperty("OPS_"+key, UUID.randomUUID().toString());
        return env;
    }

    @Test void missingOrRepeatedCredentialsPreventProtectedStartup() {
        var env=settings().withProperty("OPS_ADMIN_PASSWORD","");
        assertThrows(IllegalStateException.class,()->new Access(env));
        var duplicate=settings();
        duplicate.setProperty("OPS_OPERATOR_PASSWORD",duplicate.getProperty("OPS_ADMIN_PASSWORD"));
        assertThrows(IllegalStateException.class,()->new Access(duplicate));
    }

    @Test void aDeviceCanOnlyReportItsOwnReadings() {
        var env=settings();
        var access=new Access(env);
        var req=new MockHttpServletRequest();
        assertThrows(ResponseStatusException.class,()->access.checkDevice("D1",req,false));
        req.addHeader("X-Device-Key",env.getProperty("OPS_KEY_D1"));
        assertDoesNotThrow(()->access.checkDevice("D1",req,false));
        assertThrows(ResponseStatusException.class,()->access.checkDevice("D2",req,false));
        assertThrows(ResponseStatusException.class,()->access.checkDevice("unknown",req,true));
    }

    @Test void invalidRecoveryRequestsDoNotAccessDatabase() {
        var db=mock(JdbcTemplate.class);
        var recovery=new Recovery(db,mock(Worker.class));
        assertThrows(ResponseStatusException.class,()->recovery.failures("events","",101));
        assertThrows(ResponseStatusException.class,()->recovery.failures("notifications","01",10));
        assertThrows(ResponseStatusException.class,()->recovery.failures("unknown","",10));
        assertThrows(ResponseStatusException.class,()->recovery.history(10,-1L));
        verifyNoInteractions(db);
    }

    @Test void accessDeniedMapsTo403Not500() {
        var advice=new InputChecks();
        var response=advice.denied(new AccessDeniedException("admin only"));
        assertEquals(403,response.getStatusCode().value());
        assertTrue(response.getBody().toString().contains("FORBIDDEN"));
    }

    @Test void bcryptEncoderHashesAndMatchesPasswords() {
        var env=settings();
        var access=new Access(env);
        var encoder=access.passwordEncoder();
        String raw=env.getProperty("OPS_ADMIN_PASSWORD");
        String hash=encoder.encode(raw);
        assertNotEquals(raw,hash);
        assertTrue(encoder.matches(raw,hash));
        assertFalse(encoder.matches("wrong-password",hash));
    }
}
