# The browser server of the UI audit loop (issue #3232 part 7, docs/design.md "UI audit loop"): the image of a browser box
# for the built-in `playwright` browser driver. Microsoft's Playwright image holds the browsers and their system packages;
# this adds Playwright's own CLI of the same version, which serves them as a browser server. The version is the one the
# hopper's client pins (`playwright-core` in package.json, `PLAYWRIGHT_VERSION` in src/plugins/browser-driver/playwright/):
# a client and a server of other versions do not connect. test/plugins/playwright-driver.test.ts keeps the two the same.
#
# The server listens on 127.0.0.1 only: the hopper reaches it through a pipe into the box, and the box publishes no port.
# A target's `server` names this image's template, the command below, and `ws://127.0.0.1:9323/` as its endpoint.
FROM mcr.microsoft.com/playwright:v1.64.0-noble
RUN npm install --global --no-audit --no-fund playwright-core@1.64.0 && npm cache clean --force
USER pwuser
WORKDIR /home/pwuser
ENV TMPDIR=/tmp
CMD ["playwright-core", "run-server", "--port", "9323", "--host", "127.0.0.1"]
