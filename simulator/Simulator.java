import java.net.*;
import java.net.http.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;

public class Simulator {
    static final String api = System.getenv().getOrDefault("API_URL", "http://127.0.0.1:8096/api/v1");
    static final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    static final Map<String, Simulator> fleet = new LinkedHashMap<>();
    static final int MAX_SERVER_ERROR_RETRIES = 3;
    static final long REPLAY_AGE_MS = 10_000L;

    final String device;
    final Path folder;
    final Object fileLock = new Object();
    final AtomicBoolean draining = new AtomicBoolean(false);
    final Map<String, Integer> serverErrorCounts = new ConcurrentHashMap<>();
    volatile boolean online = true;
    volatile boolean wasOffline = false;
    volatile boolean needsReconnectHeartbeat = false;

    Simulator(String id) throws Exception {
        device = id;
        folder = Files.createDirectories(Path.of(".simulator", device));
    }

    int post(String path, String body) {
        try {
            var builder = HttpRequest.newBuilder(URI.create(api + path)).timeout(Duration.ofSeconds(3));
            String deviceKey = System.getenv("OPS_KEY_" + device);
            if (deviceKey != null && !deviceKey.isBlank()) builder.header("X-Device-Key", deviceKey);
            if (body != null && !body.isEmpty()) {
                builder.header("Content-Type", "application/json")
                       .POST(HttpRequest.BodyPublishers.ofString(body));
            } else {
                builder.POST(HttpRequest.BodyPublishers.noBody());
            }
            return http.send(builder.build(), HttpResponse.BodyHandlers.discarding()).statusCode();
        } catch (Exception e) {
            return 503;
        }
    }

    String save(String kind) throws Exception {
        String id = UUID.randomUUID().toString();
        String eventType;
        String payload;
        switch (kind) {
            case "smoke" -> {
                eventType = "smoke_detected";
                payload = "{\"detected\":true}";
            }
            case "smoke-clear" -> {
                eventType = "smoke_detected";
                payload = "{\"detected\":false}";
            }
            case "battery" -> {
                eventType = "battery";
                payload = "{\"value\":15,\"unit\":\"%\"}";
            }
            case "high" -> {
                eventType = "temperature";
                payload = "{\"value\":95,\"unit\":\"C\"}";
            }
            default -> {
                eventType = "temperature";
                payload = "{\"value\":72,\"unit\":\"C\"}";
            }
        }
        boolean replay = !online || wasOffline;
        String json = """
             {"eventId":"%s","deviceId":"%s","timestamp":"%s","eventType":"%s","payload":%s,"replay":%s}
             """.formatted(id, device, Instant.now(), eventType, payload, replay);
        synchronized (fileLock) {
            var temp = folder.resolve(id + ".tmp");
            var target = folder.resolve(System.currentTimeMillis() + "-" + id + ".buffer");
            Files.writeString(temp, json, StandardCharsets.UTF_8);
            try {
                Files.move(temp, target, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException | AccessDeniedException ex) {
                Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
            }
        }
        return json;
    }

    private boolean isAged(Path file) {
        String name = file.getFileName().toString();
        int dash = name.indexOf('-');
        if (dash <= 0) return true;
        try {
            long created = Long.parseLong(name.substring(0, dash));
            return System.currentTimeMillis() - created > REPLAY_AGE_MS;
        } catch (NumberFormatException ignored) {
            return true;
        }
    }

    void drain() throws Exception {
        if (!online || !draining.compareAndSet(false, true)) return;
        try {
            if (needsReconnectHeartbeat) {
                int hbStatus = post("/devices/" + device + "/heartbeat", "");
                if (hbStatus != 200) {
                    System.err.println(device + " reconnect heartbeat failed (HTTP " + hbStatus + "); deferring replay");
                    return;
                }
                needsReconnectHeartbeat = false;
            }
            List<Path> pending;
            synchronized (fileLock) {
                try (var files = Files.list(folder)) {
                    pending = files.filter(p -> p.toString().endsWith(".buffer")).sorted().limit(120).toList();
                }
            }
            for (Path f : pending) {
                if (!online) break;
                String name = f.getFileName().toString();
                String body = Files.readString(f, StandardCharsets.UTF_8);
                if (wasOffline || isAged(f)) {
                    body = body.replace("\"replay\":false", "\"replay\":true");
                }
                int status = post("/events", body);
                if (status == 200 || status == 202) {
                    Files.deleteIfExists(f);
                    serverErrorCounts.remove(name);
                } else if (status == 401 || status == 403) {
                    System.err.println(device + " credential rejected. Check OPS_KEY_" + device + ". Buffer retained.");
                    break;
                } else if (status == 429) {
                    System.out.println(device + " backpressure (HTTP 429); retaining buffer and retrying shortly");
                    break;
                } else if (Set.of(400, 404, 409, 413, 422).contains(status)) {
                    quarantine(f, status);
                } else if (status == 500 || status == 502 || status == 504) {
                    int n = serverErrorCounts.merge(name, 1, Integer::sum);
                    if (n >= MAX_SERVER_ERROR_RETRIES) {
                        System.err.println(device + " quarantining poison event after " + n + " server errors (" + status + "): " + name);
                        quarantine(f, status);
                    } else {
                        System.out.println(device + " retained pending messages after HTTP " + status + " (attempt " + n + "/" + MAX_SERVER_ERROR_RETRIES + ")");
                        break;
                    }
                } else {
                    System.out.println(device + " retained pending messages (" + status + ")");
                    break;
                }
            }
            if (online && bufferedCount() == 0) {
                wasOffline = false;
            }
        } finally {
            draining.set(false);
        }
    }

    private void quarantine(Path f, int status) throws Exception {
        String name = f.getFileName().toString();
        serverErrorCounts.remove(name);
        Path bad = f.resolveSibling(name + ".bad");
        Files.move(f, bad, StandardCopyOption.REPLACE_EXISTING);
        System.err.println(device + " moved rejected event (HTTP " + status + ") to " + bad.getFileName());
    }

    long bufferedCount() throws Exception {
        try (var files = Files.list(folder)) {
            return files.filter(p -> p.toString().endsWith(".buffer")).count();
        }
    }

    volatile String lastSent;

    void command(String action) {
        try {
            switch (action) {
                case "off" -> {
                    online = false;
                    wasOffline = true;
                    needsReconnectHeartbeat = true;
                }
                case "on" -> {
                    online = true;
                }
                case "repeat" -> {
                    if (online && lastSent != null) {
                        System.out.println(device + " repeat -> HTTP " + post("/events", lastSent));
                    } else {
                        System.out.println(device + " repeat skipped (offline or no previous event)");
                    }
                }
                case "invalid" -> {
                    if (online) System.out.println(device + " invalid -> HTTP " + post("/events", "{}"));
                }
                case "burst" -> {
                    for (int i = 0; i < 100; i++) lastSent = save("normal");
                }
                case "high", "smoke", "smoke-clear", "battery", "normal" -> lastSent = save(action);
                default -> {
                    System.out.println("Unknown action: " + action);
                    return;
                }
            }
            drain();
            System.out.println(device + " " + action + " buffered=" + bufferedCount());
        } catch (Exception e) {
            System.err.println(device + " " + e);
        }
    }

    public static void main(String[] args) throws Exception {
        String configured = System.getenv().getOrDefault("DEVICES", "D1,D2,D3");
        List<String> ids = Arrays.stream(configured.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList();
        var clock = Executors.newScheduledThreadPool(Math.max(1, ids.size()));
        for (String id : ids) {
            var sim = new Simulator(id);
            fleet.put(id, sim);
            if (args.length > 0) sim.command("normal");
            else clock.scheduleAtFixedRate(() -> sim.command("normal"), 0, 5, TimeUnit.SECONDS);
        }
        if (args.length > 0) {
            clock.shutdown();
            return;
        }
        System.out.println("Commands: <device> normal|high|smoke|smoke-clear|battery|off|on|repeat|invalid|burst or quit");
        var input = new Scanner(System.in);
        while (input.hasNextLine()) {
            var line = input.nextLine().trim();
            if (line.isEmpty()) continue;
            var parts = line.split("\\s+");
            if (parts[0].equals("quit")) break;
            if (parts.length == 2 && fleet.containsKey(parts[0])) fleet.get(parts[0]).command(parts[1]);
            else System.out.println("Use e.g.: D1 high, D2 off, D2 on, D3 smoke, D3 smoke-clear, D1 battery, D1 burst, quit");
        }
        clock.shutdownNow();
    }
}
