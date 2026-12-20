FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.js ./
COPY public ./public
ENV NODE_ENV=production
# A plataforma define PORT; 3000 é o padrão local.
EXPOSE 3000
CMD ["npm", "start"]
