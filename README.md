# ZeLnk — URL Shortener & Analytics Platform

A full-stack URL shortening, QR standee generation, and click telemetry platform built with **NestJS**, **TypeORM**, **PostgreSQL**, **React (Vite)**, **Tailwind CSS**, and **Capacitor (Android)**.

---

## Implemented Features

1. **URL Shortening & Redirection Engine:** Base62 short code generation, custom vanity aliases, reserved slug checks, HTTP 302 redirection, expiration timestamps, atomic click-limit enforcement, and password-protected links.
2. **Authentication & Security:** Bcrypt password hashing, JWT Access Tokens (15m) + single-use SHA-256-hashed Refresh Token Rotation (`jti`-scoped) with reuse detection, cryptographically signed guest sessions (`x-guest-id`), Helmet CSP headers, and SSRF-hardened metadata scraping.
3. **Analytics & Telemetry:** SQL-aggregated click trends (`24h`, `7d`, `30d`), unique visitor counts (keyed HMAC IP anonymization), device/browser/OS breakdowns, referrer tracking, and CSV export.
4. **QR Standee Studio & Mobile Support:** Client-side SVG/PNG QR code and branded standee poster export, plus Capacitor Android wrapper.
5. **Admin Governance Console:** Global tier/quota settings, user role/plan/status management, and link moderation.

---

## Project Architecture

```text
d:\Url Shortner\
├── backend/                  # NestJS TypeScript API
│   ├── src/
│   │   ├── admin/            # System settings, user & URL moderation
│   │   ├── analytics/        # Click telemetry & SQL aggregations
│   │   ├── auth/             # JWT auth, refresh rotation & signed guest sessions
│   │   ├── config/           # PostgreSQL & SSL configuration + TypeORM data source
│   │   ├── health/           # Health check endpoint (/health)
│   │   ├── migrations/       # TypeORM SQL migrations
│   │   ├── redirects/        # HTTP 302 redirect & password gate controller
│   │   ├── subscription/     # Plan limits & user usage summaries
│   │   ├── urls/             # URL CRUD, bulk shortening & SSRF-safe metadata fetcher
│   │   └── users/            # User entity, plan helpers & Cloudinary avatar uploads
│   └── test/
├── frontend/                 # React 18 + Vite + Tailwind CSS + Capacitor Android
│   ├── android/              # Native Android Capacitor wrapper
│   └── src/
│       ├── components/       # Views, modals, charts & QR standee UI
│       ├── services/         # Axios client with single-flight token refresh
│       ├── types/            # Shared TypeScript interfaces
│       └── utils/            # QR standee canvas generator
└── docker-compose.yml        # Local PostgreSQL 16 (and optional Redis) services
```

---

## Local Setup & Execution Guide

### 1. Start PostgreSQL (Docker Compose)
In the project root:
```bash
docker compose up -d
```
* **PostgreSQL:** Running on port `5435` (mapped to internal `5432`)

### 2. Run NestJS Backend
Copy `backend/.env.example` to `backend/.env` and set strong secrets before starting:
```bash
cd backend
npm install
npm run start:dev
```
* Backend runs on: `http://localhost:5000`
* API base: `http://localhost:5000/api/urls`
* Redirects: `http://localhost:5000/:shortCode`

### 3. Run React Frontend
```bash
cd frontend
npm install
npm run dev
```
* Frontend runs on: `http://localhost:3000`

---

## Testing & Verification

```bash
cd backend
npm test
```
