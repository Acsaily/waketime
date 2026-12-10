// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { SyncPanel } from '../../src/features/settings/SyncPanel';
import { createSyncCoordinator, type WireRequest } from '../../src/sync/index';
import { defaultData, projectMirror } from '../../src/application/index';

it('previews transfer identity and does not contact the receiver before the explicit replacement action', async () => {
  const calls: WireRequest[] = [];
  const sync = createSyncCoordinator({
    port: {
      load: async () => null,
      save: async () => {},
      request: async (request) => {
        calls.push(request);
        if (request.path === 'pair')
          return {
            status: 200,
            body: {
              datasetId: 'dataset-1',
              datasetName: '家庭记录',
              token: 'token-test',
              revision: 4,
              requiresFull: true,
            },
          };
        return { status: 200, body: { revision: 5, changed: true, lastSuccessAt: 123 } };
      },
    },
    readSnapshot: async () => projectMirror(defaultData()),
    requestId: () => 'test-request',
  });
  await sync.initialize();
  const view = render(<SyncPanel sync={sync} recoveryReviewRequired />);
  expect(screen.getByText('恢复记录待核对，暂不上传')).toBeInTheDocument();
  expect(screen.getByLabelText('配对码')).toBeDisabled();
  expect(calls).toEqual([]);
  view.rerender(<SyncPanel sync={sync} />);
  const code = Buffer.from(
    JSON.stringify({
      version: 1,
      url: 'https://receiver.test:8443',
      code: 'synthetic',
      datasetId: 'dataset-1',
      datasetName: '家庭记录',
      mode: 'transfer',
    }),
  ).toString('base64url');
  fireEvent.change(screen.getByLabelText('配对码'), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: '核对配对信息' }));
  expect(screen.getByText('家庭记录')).toBeInTheDocument();
  expect(screen.getByText('https://receiver.test:8443')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('替换此数据集的整个当前镜像');
  expect(calls).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: '确认迁移并替换镜像' }));
  await waitFor(() => expect(sync.getSnapshot()).toMatchObject({ pending: false, revision: 5 }));
  expect(calls.map((r) => r.path)).toEqual(['pair', 'sync']);
  expect(calls[1].body).toMatchObject({ full: true, baseRevision: 4 });
});
