FROM maven:3.10.2-eclipse-temurin-27 AS build
WORKDIR /api
COPY pom.xml .
RUN mvn -B dependency:go-offline
COPY src src
RUN mvn -B package
FROM eclipse-temurin:21-jre
COPY --from=build /api/target/operations-0.1.0.jar /app.jar
ENV SERVER_ADDRESS=0.0.0.0 OPS_DEMO=false
USER 10001
EXPOSE 8096
ENTRYPOINT ["java","-jar","/app.jar"]
