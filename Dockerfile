FROM node:25-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV PORT=3000 DATABASE_PATH=/app/data/twiggy.sqlite
EXPOSE 3000
CMD ["npm", "start"]
