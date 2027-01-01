# Java API

This directory is a standalone Maven project. Requires Java 21+, Maven 3.9 and a MySQL 8 schema. The API does not serve React or need npm.

- Set SPRING_DATASOURCE_URL to the JDBC URL of a dedicated database, SPRING_DATASOURCE_USERNAME to the database user and OPS_PASSWORD to its secret. The demo defaults use operations on 127.0.0.1:33841 and user ops. The database account must be able to create tables. Keep secrets outside version control.
- Build with mvn package. Run java -jar target/operations-0.1.0.jar or mvn spring-boot:run. Windows run.ps1 discovers an installed Maven or an existing wrapper cache.
- SERVER_ADDRESS defaults to loopback. SERVER_PORT defaults to 8096. Keep this private behind a reverse proxy. Set OPS_DEMO=false outside local demos and OPS_WORKER=false to pause background processing. Use a single instance for now.
- Probe /actuator/health/liveness and /actuator/health/readiness. Inspect /api/v1/operations for worker and delivery health. Monitor pending age, failed jobs, receiver failures and database free space.
- Independent image build from here: docker build -t relay-api . Configure the database variables at runtime. Do not expose the unauthenticated prototype publicly.
