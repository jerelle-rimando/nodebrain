import type { NextFunction, Request, Response } from 'express';

// Who may use the backend's API.
//
// The backend listens on 127.0.0.1 only, but that alone lets in a web page
// that points its own hostname at 127.0.0.1 (DNS rebinding). So every
// request must be addressed to this backend by name (hostGuard): Host is
// 127.0.0.1:<port> or localhost:<port>.

let allowedHosts = new Set<string>();

function refuse(res: Response, status: number, error: string): void {
  res.status(status).json({ success: false, error });
}

// ── 1. Host ─────────────────────────────────────────────────────────────────

export function setPort(port: number): void {
  allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
}

export function hostGuard(req: Request, res: Response, next: NextFunction): void {
  if (!allowedHosts.has(String(req.headers.host ?? '').toLowerCase())) {
    refuse(res, 403, 'This address is not NodeBrain.');
    return;
  }
  next();
}
