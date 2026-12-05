# LinkedIn Auto-Poster

A Node.js + Express web app to connect your personal LinkedIn account via OAuth 2.0, create posts, and schedule them for automatic publishing using Supabase PostgreSQL and `node-cron`.

## Features

- **LinkedIn OAuth 2.0**: Connect your personal LinkedIn profile (`openid`, `profile`, `w_member_social`).
- **Post Now or Schedule**: Publish immediately or pick a future date/time.
- **Background Scheduler**: Checks every minute for due posts and publishes them via `POST https://api.linkedin.com/rest/posts`.
- **Supabase PostgreSQL**: Stores connected account tokens and scheduled/published/failed posts.

## Setup

### 1. LinkedIn Developer App

1. Create an app in the [LinkedIn Developer Portal](https://www.linkedin.com/developers/apps).
2. In the **Products** tab, add:
   - **Share on LinkedIn** (`w_member_social`)
   - **Sign In with LinkedIn using OpenID Connect** (`openid`, `profile`)
3. In the **Auth** tab, add the Authorized Redirect URL:
   ```
   http://localhost:3001/auth/linkedin/callback
   ```

### 2. Environment Variables

Copy `.env.example` to `.env` and fill in your credentials:

```env
PORT=3001
LINKEDIN_CLIENT_ID=your_client_id
LINKEDIN_CLIENT_SECRET=your_client_secret
LINKEDIN_REDIRECT_URI=http://localhost:3001/auth/linkedin/callback
LINKEDIN_VERSION=202611
DATABASE_URL=postgresql://postgres:password@db.yourproject.supabase.co:5432/postgres
```

### 3. Install & Run

```bash
npm install
npm start
```

Open `http://localhost:3001` in your browser, click **Connect LinkedIn**, and start scheduling posts.
