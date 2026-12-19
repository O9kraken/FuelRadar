CREATE EXTENSION IF NOT EXISTS postgis;
CREATE TABLE IF NOT EXISTS cities(
 id text PRIMARY KEY, metadata jsonb NOT NULL,
 center geometry(Point,4326) NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS stations(
 id text PRIMARY KEY, city text NOT NULL REFERENCES cities(id),
 metadata jsonb NOT NULL, point geometry(Point,4326) NOT NULL,
 active boolean NOT NULL DEFAULT true, CHECK(ST_IsValid(point))
);
CREATE INDEX IF NOT EXISTS station_location ON stations USING gist(point);
CREATE INDEX IF NOT EXISTS station_city ON stations(city) WHERE active;
CREATE TABLE IF NOT EXISTS station_fuels(
 station text REFERENCES stations(id), fuel text, PRIMARY KEY(station,fuel)
);
CREATE TABLE IF NOT EXISTS sources(
 id text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true, reset_at timestamptz NOT NULL DEFAULT '-infinity'
);
CREATE TABLE IF NOT EXISTS evidence(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 station text NOT NULL, fuel text NOT NULL,
 FOREIGN KEY(station,fuel) REFERENCES station_fuels(station,fuel),
 source text NOT NULL REFERENCES sources(id), event text NOT NULL, kind text NOT NULL CHECK(kind IN ('api','operator','driver')),
 observed timestamptz NOT NULL, received timestamptz NOT NULL DEFAULT now(),
 expires timestamptz NOT NULL CHECK(expires>observed),
 body jsonb NOT NULL, schema_version smallint NOT NULL DEFAULT 1,
 guest text, decision text DEFAULT 'accepted' CHECK(decision IN ('accepted','review','removed','withdrawn')),
 UNIQUE(source,event)
);
CREATE INDEX IF NOT EXISTS evidence_time ON evidence(station,fuel,observed DESC);
CREATE INDEX IF NOT EXISTS report_guest ON evidence(guest,received DESC) WHERE guest IS NOT NULL;
CREATE TABLE IF NOT EXISTS audit_log(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor text NOT NULL, action text NOT NULL, target text NOT NULL, reason text NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS outbox(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, city text NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS quarantine(
 source text NOT NULL, event text NOT NULL, reason text NOT NULL, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(source,event)
);
