import { useMemo } from 'react';
import { AdminPanel } from './components/AdminPanel';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MemberPortal } from './components/MemberPortal';

export default function App() {
  const isAdminView = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('view')?.toLowerCase() === 'admin';
  }, []);

  return (
    <ErrorBoundary>
      {isAdminView ? <AdminPanel /> : <MemberPortal />}
    </ErrorBoundary>
  );
}
