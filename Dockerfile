# Player Tracker in a container. Data lives in the /data volume.
#   docker build -t player-tracker .
#   docker run -d --name player-tracker --restart unless-stopped -p 8787:8787 -v player-tracker-data:/data player-tracker
FROM node:22-alpine
WORKDIR /app
COPY server.js ./
COPY public ./public
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
VOLUME /data
EXPOSE 8787
CMD ["node", "--no-warnings", "server.js"]
