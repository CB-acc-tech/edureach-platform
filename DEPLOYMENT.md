# EduReach Deployment Guide

This repository is split into two deployable parts:

- `client`: Vite + React frontend for Vercel
- `server`: Node.js + Express API for Render
- `MongoDB Atlas`: database and vector search store for the RAG flow

## Important Constraint

The current frontend is hardcoded to call `http://localhost:5000/api` from `client/src/services/api.ts`.

That means the site cannot be fully production-deployed until the frontend API base URL is made environment-driven. I did not change any application source files, so the repo is currently prepared for deployment only at the config/documentation level.

## Recommended Deployment Targets

- Frontend: Vercel
- Backend: Render Web Service
- Database: MongoDB Atlas

## Render Setup

1. Create a new Web Service from the `server` folder.
2. Use Node.js 24 or the closest supported Node version.
3. Set build command to `npm install && npm run build`.
4. Set start command to `npm run start`.
5. Add these environment variables:
   - `MONGODB_URI`
   - `GOOGLE_API_KEY`
   - `JWT_SECRET`
   - `JWT_EXPIRES_IN`
   - `VAPI_API_KEY`
   - `VAPI_PHONE_NUMBER_ID`
   - `VAPI_ASSISTANT_ID`
   - `CLIENT_URL`

6. Set `CLIENT_URL` to the final Vercel domain.

## Vercel Setup

1. Import the `client` folder as a Vercel project.
2. Set the project root to `client`.
3. Use build command `npm run build`.
4. Use output directory `dist`.
5. Set the frontend API base URL environment variable once the app is updated to use it:
   - `VITE_API_BASE_URL=https://your-render-service.onrender.com/api`

## MongoDB Atlas Setup

1. Create or use an Atlas cluster.
2. Create a database user with read/write access.
3. Add the Render service IP policy you need, or temporarily allow `0.0.0.0/0` during setup.
4. Store the Atlas connection string in `MONGODB_URI`.
5. Make sure the vector search index required by the RAG flow exists for the collection used by the knowledge base.

## Files Added For Deployment

- `client/vercel.json`
- `server/render.yaml`
- `client/.env.production.example`
- `server/.env.example`

## Next Source Change Needed

To make the deployed frontend actually talk to Render, update the frontend API client to read the API base URL from `VITE_API_BASE_URL` instead of using `http://localhost:5000/api`.
