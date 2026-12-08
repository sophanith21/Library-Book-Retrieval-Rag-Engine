
FROM node:22-alpine AS build
ARG APP
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

# Generate Prisma Client
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npx prisma generate

# Build selected NestJS application
RUN npx nest build ${APP}

FROM node:22-alpine
ARG APP
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

# Copy compiled application
COPY --from=build /app/dist/apps/${APP} ./dist

# Copy generated Prisma Client
COPY --from=build /app/libs/prisma/src/generated ./libs/prisma/src/generated
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./prisma.config.ts
# Start application
CMD ["node", "dist/main.js"]
