// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { RecoveryReviewBanner } from '../../src/app/RecoveryReviewBanner';

it('requires deliberate review, not a generic dismissal, and preserves the banner on confirmation failure', async () => {
  let historyVisits = 0;
  let confirmations = 0;
  render(
    <RecoveryReviewBanner
      recoveredFrom="backup"
      cycleCount={3}
      onViewHistory={() => {
        historyVisits++;
      }}
      onConfirm={async () => {
        confirmations++;
        throw new Error('cannot save');
      }}
    />,
  );
  expect(screen.queryByRole('button', { name: '知道了' })).toBeNull();
  expect(screen.getByText(/同步已暂停/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '查看恢复记录' }));
  expect(historyVisits).toBe(1);
  expect(confirmations).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: '已核对记录，允许同步' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('cannot save'));
  expect(confirmations).toBe(1);
  expect(screen.getByRole('button', { name: '已核对记录，允许同步' })).toBeEnabled();
});
