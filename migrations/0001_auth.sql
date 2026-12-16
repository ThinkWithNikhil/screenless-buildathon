-- Better Auth 1.7.30 with Google, email OTP and database rate limiting.
create table "user" (
  "id" text not null primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" integer not null,
  "image" text,
  "createdAt" date not null,
  "updatedAt" date not null
);

create table "session" (
  "id" text not null primary key,
  "expiresAt" date not null,
  "token" text not null unique,
  "createdAt" date not null,
  "updatedAt" date not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references "user" ("id") on delete cascade
);

create table "account" (
  "id" text not null primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references "user" ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" date,
  "refreshTokenExpiresAt" date,
  "scope" text,
  "password" text,
  "createdAt" date not null,
  "updatedAt" date not null
);

create table "verification" (
  "id" text not null primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" date not null,
  "createdAt" date not null,
  "updatedAt" date not null
);

create table "rateLimit" (
  "id" text not null primary key,
  "key" text not null unique,
  "count" integer not null,
  "lastRequest" bigint not null
);

create index "session_userId_idx" on "session" ("userId");

create index "account_userId_idx" on "account" ("userId");

-- Keep the same workspace subject when the owner moves from Cloudflare Access.
create table "workspace_owner" (
  "userId" text not null primary key references "user" ("id") on delete cascade,
  "subject" text not null unique
);

-- One provider identity and one live challenge per identifier.
create unique index "account_provider_identity" on "account" ("providerId", "accountId");
create unique index "verification_unique_identifier" on "verification" ("identifier");

-- One reusable request counter per account and API route, across all Workers.
create table "usage_window" (
  "key" text not null primary key,
  "started" integer not null,
  "count" integer not null
);
