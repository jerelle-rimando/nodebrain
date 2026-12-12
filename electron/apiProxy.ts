import * as http from 'http';

// The frontend server's /api branch: forwards the app page's request to the
// backend and the backend's reply back to the page (see serveStaticFrontend
// in main.ts). Kept apart from main.ts so tests can run it without Electron.

export interface ApiProxyTarget {
  host: string;
  port: number;
  // Removed before forwarding when the backend isn't on this computer, so the
  // launch key only ever goes to a local backend.
  stripHeader?: string;
  log: (msg: string) => void;
}

export function proxyApiRequest(req: http.IncomingMessage, res: http.ServerResponse, target: ApiProxyTarget): void {
  // Forwarded as sent (the app's own page carries the launch key, put on its
  // requests by Electron), apart from Host.
  const headers: http.OutgoingHttpHeaders = { ...req.headers, host: `${target.host}:${target.port}` };
  if (target.stripHeader) delete headers[target.stripHeader];
  // For the log: method and path only. The query string can hold names the
  // person typed; headers are never logged (one is the launch key).
  const where = `${req.method ?? 'GET'} ${(req.url ?? '').split('?')[0]}`;

  // Set once either side has been closed on purpose, so the other side's
  // resulting error isn't reported as a failure.
  let pageGone = false;
  let reported = false;
  const backendFailed = (what: string) => {
    if (pageGone || reported) return;
    reported = true;
    if (!res.headersSent) {
      target.log(`[Proxy] ${where}: ${what}; answered 502`);
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'backend not ready' }));
    } else {
      // The reply had already started: most often the live event stream
      // (/api/events) when the backend restarts. Closing the page's side is
      // what lets its EventSource notice and reconnect; left open, it would
      // wait forever on a backend that is gone.
      target.log(`[Proxy] ${where}: ${what} mid-reply; closed the page's connection`);
      res.destroy();
    }
  };

  const proxyReq = http.request(
    { hostname: target.host, port: target.port, path: req.url, method: req.method, headers },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
      res.flushHeaders();
      proxyRes.pipe(res);
      proxyRes.on('error', (err: NodeJS.ErrnoException) => backendFailed(`backend reply failed (${err.code ?? err.message})`));
      proxyRes.on('close', () => {
        if (!proxyRes.complete) backendFailed('backend closed the reply early');
      });
    },
  );
  proxyReq.on('error', (err: NodeJS.ErrnoException) => backendFailed(`backend request failed (${err.code ?? err.message})`));

  // The page closing its side (an EventSource reconnecting, the window
  // reloading) ends the backend request too, so the backend lets go of that
  // stream instead of writing to it for the rest of the session.
  res.on('close', () => {
    if (res.writableFinished) return;
    pageGone = true;
    proxyReq.destroy();
  });

  req.pipe(proxyReq);
}
