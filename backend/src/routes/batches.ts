import { Router, Request, Response } from 'express';
import { getWorkflowById } from '../db/workflowRepository';
import { getBatch, getBatchRows } from '../db/batchRepository';
import {
  BatchError, batchView, createBatchFromToken, decideUnsure, discardBatch, getLatestBatch, pauseBatch, resumeBatch, rowPicture,
  setFolder, setMapping, setTab, startBatch, stopBatch,
} from '../replay/batchRunner';

// Spreadsheet batches (replay/batchRunner.ts). The sheet and the folder come
// in as tokens from the app's own pickers (batch/pickedPaths.ts): no route
// takes a path, and none sends one back. Only their names leave the backend.
export const batchesRouter = Router();

function send(res: Response, fn: () => Promise<unknown>): void {
  fn().then((data) => res.json({ success: true, data }))
    .catch((err) => {
      if (err instanceof BatchError) {
        res.status(400).json({ success: false, error: err.message });
        return;
      }
      console.error('[batches]', err instanceof Error ? err.message : err);
      res.status(500).json({ success: false, error: 'Something went wrong with the spreadsheet batch. Try again.' });
    });
}

// The batch to show for a workflow: one not finished with, else none.
batchesRouter.get('/workflows/:id/batch', (req: Request, res: Response) => {
  if (!getWorkflowById(req.params.id)) {
    res.status(404).json({ success: false, error: "That workflow doesn't exist anymore." });
    return;
  }
  send(res, async () => {
    const id = getLatestBatch(req.params.id);
    return id ? batchView(id) : null;
  });
});

// { sheetToken } → a new batch, columns matched where the names fit.
batchesRouter.post('/workflows/:id/batches', (req: Request, res: Response) => {
  send(res, async () => {
    const id = await createBatchFromToken(req.params.id, (req.body ?? {}).sheetToken);
    return batchView(id);
  });
});

batchesRouter.get('/batches/:id', (req: Request, res: Response) => {
  send(res, async () => {
    const view = await batchView(req.params.id);
    if (!view) throw new BatchError("That batch doesn't exist anymore.");
    return view;
  });
});

// { tab?, folderToken?, mapping?, idColumn? } while setting up. tab: another
// worksheet of the workbook, whose columns are then matched afresh. folderToken null
// takes the folder off again.
batchesRouter.patch('/batches/:id', (req: Request, res: Response) => {
  send(res, async () => {
    const body = (req.body ?? {}) as { tab?: unknown; folderToken?: unknown; mapping?: unknown; idColumn?: unknown };
    if (body.tab !== undefined) await setTab(req.params.id, body.tab);
    if (body.folderToken !== undefined) setFolder(req.params.id, body.folderToken);
    if (body.mapping !== undefined || body.idColumn !== undefined) await setMapping(req.params.id, body.mapping, body.idColumn);
    return batchView(req.params.id);
  });
});

batchesRouter.post('/batches/:id/start', (req: Request, res: Response) => {
  // { rows?: number[] }: the sheet row numbers the person picked.
  send(res, async () => { await startBatch(req.params.id, (req.body ?? {}).rows); return batchView(req.params.id); });
});

batchesRouter.post('/batches/:id/pause', (req: Request, res: Response) => {
  send(res, async () => { pauseBatch(req.params.id); return batchView(req.params.id); });
});

batchesRouter.post('/batches/:id/stop', (req: Request, res: Response) => {
  send(res, async () => { stopBatch(req.params.id); return batchView(req.params.id); });
});

// { newRows?: 'run' | 'leave' } — the answer when the sheet changed.
batchesRouter.post('/batches/:id/resume', (req: Request, res: Response) => {
  send(res, async () => {
    const answer = (req.body ?? {}).newRows;
    const change = await resumeBatch(req.params.id, answer === 'run' || answer === 'leave' ? answer : undefined);
    const view = await batchView(req.params.id);
    return view && change ? { ...view, sheetChange: change } : view;
  });
});

// { choice: 'went_through' | 'run_again' | 'skip' } for an unsure row.
batchesRouter.post('/batches/:id/rows/:rowId/decide', (req: Request, res: Response) => {
  send(res, async () => {
    decideUnsure(req.params.id, req.params.rowId, (req.body ?? {}).choice);
    return batchView(req.params.id);
  });
});

// The latest picture of a row's run.
batchesRouter.get('/batches/:id/rows/:rowId/picture', (req: Request, res: Response) => {
  const batch = getBatch(req.params.id);
  const row = batch ? getBatchRows(batch.id).find((r) => r.id === req.params.rowId) : undefined;
  const file = row?.runId ? rowPicture(row.runId)?.file : undefined;
  if (!file) {
    res.status(404).json({ success: false, error: 'There is no picture for this row.' });
    return;
  }
  res.sendFile(file);
});

// A batch set up but not started: gone, with its rows. Refused once any row ran.
batchesRouter.delete('/batches/:id', (req: Request, res: Response) => {
  send(res, async () => { discardBatch(req.params.id); return { id: req.params.id }; });
});
