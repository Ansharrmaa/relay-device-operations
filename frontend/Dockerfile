FROM node:26-alpine AS build
WORKDIR /ui
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
FROM nginx:alpine
COPY --from=build /ui/dist/ /usr/share/nginx/html/
COPY default.conf.template /etc/nginx/templates/default.conf.template
ENV API_TARGET=http://backend:8096
