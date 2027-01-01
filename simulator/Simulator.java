import java.net.*;
import java.net.http.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;

public class Simulator {
    static final String api=System.getenv().getOrDefault("API_URL","http://127.0.0.1:8096/api/v1");
    static final HttpClient http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
    static final Map<String,Simulator> fleet=new LinkedHashMap<>();
    final String device;
    final Path folder;
    boolean online=true;
    String last;
    Simulator(String id)throws Exception{
        device=id;
        folder=Files.createDirectories(Path.of(".simulator",device));
    }
    int post(String path,String body){
        try{
            var req=HttpRequest.newBuilder(URI.create(api+path)).timeout(Duration.ofSeconds(3))
                .header("Content-Type","application/json").POST(HttpRequest.BodyPublishers.ofString(body)).build();
            return http.send(req,HttpResponse.BodyHandlers.discarding()).statusCode();
        }catch(Exception e){return 503;}
    }
    void save(String kind)throws Exception{
        String id=UUID.randomUUID().toString();
        boolean smoke=kind.equals("smoke");
        String payload=smoke?"{\"detected\":true}":"{\"value\":"+(kind.equals("high")?95:72)+",\"unit\":\"C\"}";
        last="""
             {"eventId":"%s","deviceId":"%s","timestamp":"%s","eventType":"%s","payload":%s,"replay":false}
             """.formatted(id,device,Instant.now(),smoke?"smoke_detected":"temperature",payload);
        var temp=folder.resolve(id+".tmp");
        Files.writeString(temp,last,StandardCharsets.UTF_8);
        Files.move(temp,folder.resolve(System.currentTimeMillis()+"-"+id+".buffer"),StandardCopyOption.ATOMIC_MOVE);
    }
    void drain()throws Exception{
        if(!online)return;
        try(var files=Files.list(folder)){
            for(Path f:files.filter(p->p.toString().endsWith(".buffer")).sorted().limit(120).toList()){
                String body=Files.readString(f);
                if(!body.equals(last))body=body.replace("\"replay\":false","\"replay\":true");
                int status=post("/events",body);
                if(status==200||status==202)Files.delete(f);
                else if(Set.of(400,404,409,413,422).contains(status))Files.move(f,f.resolveSibling(f.getFileName()+".bad"));
                else {System.out.println(device+" retained pending messages "+status);break;}
            }
        }
    }
    synchronized void command(String action){
        try{
            switch(action){
                case "off" -> online=false;
                case "on" -> {online=true;last=null;post("/devices/"+device+"/heartbeat","");}
                case "repeat" -> {if(online&&last!=null)System.out.println(post("/events",last));}
                case "invalid" -> {if(online)System.out.println(post("/events","{}"));}
                case "burst" -> {for(int i=0;i<100;i++)save("normal");}
                case "high","smoke","normal" -> save(action);
                default -> {System.out.println("Unknown action");return;}
            }
            drain();
            try(var files=Files.list(folder)){
                System.out.println(device+" "+action+" buffered="+files.filter(f->f.toString().endsWith(".buffer")).count());
            }
        }catch(Exception e){System.err.println(device+" "+e);}
    }
    public static void main(String[] args)throws Exception{
        var clock=Executors.newScheduledThreadPool(3);
        for(String id:List.of("D1","D2","D3")){
            var sim=new Simulator(id);
            fleet.put(id,sim);
            if(args.length>0)sim.command("normal");
            else clock.scheduleAtFixedRate(()->sim.command("normal"),0,5,TimeUnit.SECONDS);
        }
        if(args.length>0){clock.shutdown();return;}
        System.out.println("Enter D1 high, D2 off, D2 on, D3 smoke, D1 repeat, D1 invalid, D1 burst or quit");
        var input=new Scanner(System.in);
        while(input.hasNextLine()){
            var parts=input.nextLine().trim().split("\\s+");
            if(parts[0].equals("quit"))break;
            if(parts.length==2 && fleet.containsKey(parts[0]))fleet.get(parts[0]).command(parts[1]);
        }
        clock.shutdownNow();
    }
}
