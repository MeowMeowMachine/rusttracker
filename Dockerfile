# Player Tracker + clan dashboard in a container. Data lives in the /data volume.
#   docker build -t player-tracker .
#   docker run -d --name player-tracker --restart unless-stopped -p 8787:8787 -p 8790:8790 -v player-tracker-data:/data player-tracker
FROM node:22-alpine
WORKDIR /app
COPY server.js clan.js rustlog.js wipe-plan.js rustplus.js rustitems.js alarm.js steamstats.js ./
COPY public ./public
ENV HOST=0.0.0.0 PORT=8787 CLAN_PORT=8790 DATA_DIR=/data
VOLUME /data
EXPOSE 8787 8790
CMD ["node", "--no-warnings", "server.js"]
