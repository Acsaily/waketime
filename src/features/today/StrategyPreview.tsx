import { activeStrategies, type CategoryCatalog } from '../../modules/classification/index';

export function StrategyPreview({ categories }: { categories: CategoryCatalog }) {
  const active = activeStrategies(categories);
  if (!active.length) return null;
  return (
    <details className="strategy-strip">
      <summary>
        明日提醒 · {active.map((item) => `${item.name} ${item.strategy}`).join(' · ')}
      </summary>
      {active.map((item) => (
        <p key={item.id}>
          {item.name} · {item.strategy}
        </p>
      ))}
    </details>
  );
}
