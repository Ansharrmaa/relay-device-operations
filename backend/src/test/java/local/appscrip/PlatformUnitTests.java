package local.appscrip;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Instant;
import java.util.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.boot.actuate.health.Status;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.PreparedStatementCreator;
import org.springframework.jdbc.support.KeyHolder;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionTemplate;

class PlatformUnitTests {
    private final ObjectMapper mapper = new ObjectMapper();

    private Api newApi(JdbcTemplate db, TransactionTemplate tx) {
        Worker worker = mock(Worker.class);
        return new Api(db, tx, worker, mock(Access.class), new SimpleMeterRegistry());
    }

    @Test
    void eventLimitRejectsOversizedEventWith413() throws Exception {
        EventLimit filter = new EventLimit(mapper);
        MockHttpServletRequest req = new MockHttpServletRequest("POST", "/api/v1/events");
        req.setServletPath("/api/v1/events");
        req.setContent("x".repeat(16385).getBytes(StandardCharsets.UTF_8));
        MockHttpServletResponse res = new MockHttpServletResponse();
        filter.doFilter(req, res, new MockFilterChain());
        assertEquals(413, res.getStatus());
        assertTrue(res.getContentAsString().contains("traceId"));
    }

    @Test
    void eventLimitRejectsOversizedRuleWith413() throws Exception {
        EventLimit filter = new EventLimit(mapper);
        MockHttpServletRequest req = new MockHttpServletRequest("POST", "/api/v1/rules");
        req.setServletPath("/api/v1/rules");
        req.setContent("x".repeat(65537).getBytes(StandardCharsets.UTF_8));
        MockHttpServletResponse res = new MockHttpServletResponse();
        filter.doFilter(req, res, new MockFilterChain());
        assertEquals(413, res.getStatus());
    }

    @Test
    void correlationFilterPropagatesValidRequestIdAndReplacesInvalid() throws Exception {
        CorrelationFilter filter = new CorrelationFilter();
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/v1/overview");
        req.addHeader("X-Request-Id", "req_abc-123");
        MockHttpServletResponse res = new MockHttpServletResponse();
        filter.doFilter(req, res, new MockFilterChain());
        assertEquals("req_abc-123", res.getHeader("X-Request-Id"));

        MockHttpServletRequest bad = new MockHttpServletRequest("GET", "/api/v1/overview");
        bad.addHeader("X-Request-Id", "bad header with spaces!");
        MockHttpServletResponse badRes = new MockHttpServletResponse();
        filter.doFilter(bad, badRes, new MockFilterChain());
        assertNotEquals("bad header with spaces!", badRes.getHeader("X-Request-Id"));
        assertNotNull(badRes.getHeader("X-Request-Id"));
    }

    @Test
    void inputChecksMapsLockContentionTo503AndUnexpectedTo500() {
        InputChecks advice = new InputChecks();
        var lockResp = advice.contention(new CannotAcquireLockException("deadlock"));
        assertEquals(503, lockResp.getStatusCode().value());

        var errResp = advice.unexpected(new RuntimeException("secret SQL detail"));
        assertEquals(500, errResp.getStatusCode().value());
        assertFalse(errResp.getBody().toString().contains("secret SQL detail"));
    }

    @Test
    void acceptsUnderscoreIdAndTrailingZeroDecimal() throws Exception {
        JdbcTemplate db = mock(JdbcTemplate.class);
        TransactionTemplate tx = mock(TransactionTemplate.class);
        when(tx.execute(any())).thenAnswer(inv -> {
            TransactionCallback<?> cb = inv.getArgument(0);
            return cb.doInTransaction(mock(TransactionStatus.class));
        });
        when(db.queryForList(startsWith("SELECT id FROM fleet"), any(Object[].class)))
            .thenReturn(List.of(Map.of("id", "D4")));
        when(db.queryForList(startsWith("SELECT * FROM samples WHERE id=?"), any(Object[].class)))
            .thenReturn(List.of());
        when(db.queryForObject(startsWith("SELECT COUNT(*) FROM samples WHERE status='PENDING'"), eq(Long.class)))
            .thenReturn(0L);
        when(db.queryForList(contains("FROM rule_versions"), any(Object[].class)))
            .thenReturn(List.of(Map.of("rule_id", 1L, "version", 1)));
        when(db.update(anyString(), any(Object[].class))).thenReturn(1);

        MockMvc mvc = MockMvcBuilders.standaloneSetup(newApi(db, tx))
            .setControllerAdvice(new InputChecks()).build();

        String body = """
            {"eventId":"EVT_1001","deviceId":"D4","timestamp":"%s","eventType":"temperature","payload":{"value":95.0000,"unit":"C"}}
            """.formatted(Instant.now());
        mvc.perform(post("/api/v1/events").contentType(MediaType.APPLICATION_JSON).content(body))
            .andExpect(status().isAccepted())
            .andExpect(jsonPath("$.eventId").value("EVT_1001"))
            .andExpect(jsonPath("$.processingStatus").value("PENDING"));
    }

    @Test
    void rejectsMissingExpectedVersionWith422AndInvalidBattery() throws Exception {
        JdbcTemplate db = mock(JdbcTemplate.class);
        TransactionTemplate tx = mock(TransactionTemplate.class);
        MockMvc mvc = MockMvcBuilders.standaloneSetup(newApi(db, tx))
            .setControllerAdvice(new InputChecks()).build();

        String patchBody = """
            {"name":"Temp","kind":"THRESHOLD","eventType":"temperature","comparison":"GT","limit":80,"recipient":"Asha","enabled":true}
            """;
        mvc.perform(patch("/api/v1/rules/1").contentType(MediaType.APPLICATION_JSON).content(patchBody))
            .andExpect(status().isUnprocessableEntity())
            .andExpect(jsonPath("$.message").value("expectedVersion is required"));

        String badBattery = """
            {"eventId":"BAT_1","deviceId":"D1","timestamp":"%s","eventType":"battery","payload":{"value":105,"unit":"%%"}}
            """.formatted(Instant.now());
        mvc.perform(post("/api/v1/events").contentType(MediaType.APPLICATION_JSON).content(badBattery))
            .andExpect(status().isUnprocessableEntity());
    }

    @Test
    void schemaHealthIndicatorReportsDownWhenMissingAndUpWhenPresent() {
        JdbcTemplate db = mock(JdbcTemplate.class);
        SchemaHealthIndicator indicator = new SchemaHealthIndicator(db);

        when(db.queryForObject(anyString(), eq(Long.class))).thenReturn(0L);
        assertEquals(Status.DOWN, indicator.health().getStatus());

        when(db.queryForObject(anyString(), eq(Long.class))).thenReturn(1L);
        assertEquals(Status.UP, indicator.health().getStatus());

        when(db.queryForObject(anyString(), eq(Long.class))).thenThrow(new RuntimeException("db offline"));
        assertEquals(Status.DOWN, indicator.health().getStatus());
    }

    @Test
    void notifierRejectsNonHttpScheme() {
        assertThrows(IllegalStateException.class, () -> new Notifier(mapper, "ftp://example.com/hook", ""));
        assertDoesNotThrow(() -> new Notifier(mapper, "http://127.0.0.1:9999/hook", "secret"));
        assertFalse(new Notifier(mapper, "", "").webhookEnabled());
    }

    @Test
    void loginThrottleBlocksAfterFiveFailuresAndClearsOnSuccess() {
        Access.LoginThrottle throttle = new Access.LoginThrottle();
        String key = "admin|127.0.0.1";
        for (int i = 0; i < 4; i++) {
            throttle.recordFailure(key);
            assertFalse(throttle.isBlocked(key));
        }
        throttle.recordFailure(key);
        assertTrue(throttle.isBlocked(key));
        throttle.clear(key);
        assertFalse(throttle.isBlocked(key));
    }

    @Test
    void acceptsValidBigDecimalComparisonBoundary() {
        assertEquals(0, new BigDecimal("95.0000").stripTrailingZeros().scale());
        assertEquals(3, new BigDecimal("95.1250").stripTrailingZeros().scale());
    }
}
