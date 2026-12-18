FROM node:22-alpine
WORKDIR /app
RUN npm install --no-save prisma@7.10.1 dotenv
COPY prisma ./prisma
COPY prisma.config.ts ./
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]
