FROM mcr.microsoft.com/playwright:v1.49.1-jammy

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
COPY tsconfig.json ./

ENV BROWSER_PROFILE_DIR=/data/profiles
ENV BROWSER_PROVIDER=local

CMD ["npx", "tsx", "src/worker.ts"]
