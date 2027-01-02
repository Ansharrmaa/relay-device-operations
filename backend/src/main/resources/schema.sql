CREATE TABLE IF NOT EXISTS fleet(
 id varchar(40) PRIMARY KEY,site varchar(100) NOT NULL,contact bigint, revision bigint default 1);
CREATE TABLE IF NOT EXISTS device_keys(
 device varchar(40) PRIMARY KEY,key_hash varchar(64) NOT NULL,enabled boolean default true,rotated bigint NOT NULL,
 FOREIGN KEY(device) REFERENCES fleet(id));
CREATE TABLE IF NOT EXISTS runtime_state(
 k varchar(40) PRIMARY KEY,v varchar(250),updated bigint NOT NULL);
CREATE TABLE IF NOT EXISTS samples(
 id varchar(40) COLLATE utf8mb4_bin PRIMARY KEY, device varchar(40) NOT NULL,
 kind varchar(32) NOT NULL, reading decimal(10,3) NOT NULL, captured bigint NOT NULL,
 received bigint NOT NULL, replay boolean NOT NULL, status varchar(20) default 'PENDING',
 attempts int default 0,due bigint default 0, reason varchar(250), processed bigint,
 rule_snapshot text, trace_id varchar(64),
 FOREIGN KEY(device) REFERENCES fleet(id), INDEX(status,due), INDEX(received,id),INDEX(device,captured),INDEX(device,received,id),INDEX(status,received,id)
) DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS latest_readings(
 device varchar(40),kind varchar(32),sample varchar(40) COLLATE utf8mb4_bin NOT NULL,
 PRIMARY KEY(device,kind),FOREIGN KEY(device) REFERENCES fleet(id), FOREIGN KEY(sample) REFERENCES samples(id)
) DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS rules(id bigint AUTO_INCREMENT PRIMARY KEY,created bigint NOT NULL);
CREATE TABLE IF NOT EXISTS rule_versions(
 rule_id bigint,version int,name varchar(100) NOT NULL,device varchar(40),kind varchar(20),
 metric varchar(32),comparison varchar(4),threshold decimal(10,3),seconds int,
 recipient varchar(120),enabled boolean,starts bigint,ends bigint,
 PRIMARY KEY(rule_id,version),FOREIGN KEY(rule_id) REFERENCES rules(id),FOREIGN KEY(device) REFERENCES fleet(id)
);
CREATE TABLE IF NOT EXISTS cases_log(
 id bigint AUTO_INCREMENT PRIMARY KEY,device varchar(40) NOT NULL,rule_id bigint NOT NULL,
 opening_version int NOT NULL,state varchar(16) default 'OPEN',opened bigint,acknowledged bigint,
 resolved bigint, revision bigint default 1, FOREIGN KEY(device) REFERENCES fleet(id),
 FOREIGN KEY(rule_id,opening_version) REFERENCES rule_versions(rule_id,version),INDEX(device,rule_id,resolved),INDEX(state),INDEX(opened,id));
CREATE TABLE IF NOT EXISTS active_incidents(
 device varchar(40),rule_id bigint,incident bigint UNIQUE,PRIMARY KEY(device,rule_id),
 FOREIGN KEY(incident) REFERENCES cases_log(id),FOREIGN KEY(rule_id) REFERENCES rules(id),FOREIGN KEY(device) REFERENCES fleet(id));
CREATE TABLE IF NOT EXISTS decisions(
 id bigint AUTO_INCREMENT PRIMARY KEY,device varchar(40),sample varchar(40) COLLATE utf8mb4_bin,
 rule_id bigint,version int,reason varchar(250),checked bigint,last_contact bigint,
 FOREIGN KEY(sample) REFERENCES samples(id),FOREIGN KEY(rule_id,version) REFERENCES rule_versions(rule_id,version),
 UNIQUE(sample,rule_id,version),
 UNIQUE KEY uq_decisions_inactivity(device,rule_id,version,last_contact)
) DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS links(
 incident bigint,decision bigint UNIQUE,PRIMARY KEY(incident,decision),
 FOREIGN KEY(incident) REFERENCES cases_log(id),FOREIGN KEY(decision) REFERENCES decisions(id));
CREATE TABLE IF NOT EXISTS actions(
 incident bigint,state varchar(16),actor varchar(120),note varchar(500),acted bigint,
 PRIMARY KEY(incident,state),FOREIGN KEY(incident) REFERENCES cases_log(id));
CREATE TABLE IF NOT EXISTS outage_markers(
 device varchar(40),rule_id bigint,contact bigint, PRIMARY KEY(device,rule_id),
 FOREIGN KEY(device) REFERENCES fleet(id),FOREIGN KEY(rule_id) REFERENCES rules(id));
CREATE TABLE IF NOT EXISTS notifications(
 incident bigint PRIMARY KEY,recipient varchar(120),status varchar(16) default 'PENDING',
 attempts int default 0,due bigint default 0,error varchar(250), delivered bigint,
 FOREIGN KEY(incident) REFERENCES cases_log(id),INDEX(status,due,incident));
CREATE TABLE IF NOT EXISTS change_log(
 id bigint AUTO_INCREMENT PRIMARY KEY,kind varchar(40),entity varchar(40),created bigint,published boolean default false, INDEX(published,id));
CREATE TABLE IF NOT EXISTS demo_inbox(incident bigint PRIMARY KEY,recipient varchar(120),received bigint);
CREATE TABLE IF NOT EXISTS install_history(version int PRIMARY KEY,installed bigint);
CREATE TABLE IF NOT EXISTS retry_audit(
 id bigint AUTO_INCREMENT PRIMARY KEY,
 queue varchar(16) NOT NULL,job_id varchar(40) COLLATE utf8mb4_bin NOT NULL,
 previous_attempts int NOT NULL,previous_error varchar(250),
 actor varchar(120) NOT NULL,note varchar(300) NOT NULL,requested bigint NOT NULL,
 INDEX idx_retry_job(queue,job_id,id)
) DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS admin_audit(
 id bigint AUTO_INCREMENT PRIMARY KEY,
 action varchar(40) NOT NULL,entity_type varchar(24) NOT NULL,entity_id varchar(64) NOT NULL,
 actor varchar(120) NOT NULL,summary varchar(300) NOT NULL,created bigint NOT NULL,
 INDEX idx_admin_audit_id(id)
) DEFAULT CHARSET=utf8mb4;
