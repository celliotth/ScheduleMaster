import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, formatDateTime } from '../lib/api';
import '../trades.css';

interface AuditItem {
  id: string;
  at: string;
  actor: string;
  role: 'manager' | 'staff' | 'system' | string;
  action: string;
  summary: string;
  weekStart: string | null;
}

const ACTION_LABELS: Record<string, string> = {
  publish: 'Published',
  'published-edit': 'Published rota changed',
  'published-reopen': 'Rota reopened',
  team: 'Team',
  coverage: 'Coverage',
  rules: 'Rules',
  locations: 'Hotels',
  company: 'Company',
  request: 'Staff request',
  'request-decision': 'Request decision',
  'trade-open': 'Trade offered',
  'trade-cancel': 'Trade cancelled',
  'manager-add': 'Manager added',
  'manager-update': 'Manager updated',
  settings: 'Setting',
};

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}

export default function ActivityView() {
  const [items, setItems] = useState<AuditItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const result = await api<{ items: AuditItem[] }>('/api/activity?limit=200');
      setItems(result.items);
      setError('');
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <div className="empty-state">Opening the activity log…</div>;

  return (
    <div className="activity-view">
      <div className="section-head">
        <div>
          <h2>Activity log</h2>
          <p className="muted">
            Every publish, every change to an already-published rota, staff requests, trade offers
            and manager-account changes — with who made them and when.
          </p>
        </div>
        <button className="btn tiny" onClick={() => void load()}>
          Refresh
        </button>
      </div>

      {error && <div className="banner warn">{error}</div>}

      {items.length === 0 ? (
        <div className="empty-state">
          Nothing logged yet. Publish a rota or change a published week and it will appear here.
        </div>
      ) : (
        <ol className="activity-list">
          {items.map((item) => (
            <li
              key={item.id}
              className={`activity-item ${item.action === 'published-edit' ? 'important' : ''}`}
            >
              <span className={`activity-action action-${item.action}`}>
                {ACTION_LABELS[item.action] || item.action}
              </span>
              <div className="activity-body">
                <p>{item.summary}</p>
                <div className="activity-meta">
                  <span className={`activity-role ${item.role}`}>{item.role}</span>
                  <strong>{item.actor}</strong>
                  <span>{formatDateTime(item.at)}</span>
                  {item.weekStart && <span>Week of {item.weekStart}</span>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
