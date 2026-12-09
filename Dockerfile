# Only the app code goes in the image (~1 MB). The data files are mounted at
# runtime, because footprints.pmtiles is 114 MB: too big for a git repo and
# far too big to rebuild an image for every data refresh.
FROM nginx:alpine
COPY site/index.html site/app.js site/basemap.json /usr/share/nginx/html/
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
