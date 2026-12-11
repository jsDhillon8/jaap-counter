import { Suspense, lazy, useSyncExternalStore } from 'react'
import App from './App.tsx'

// The admin dashboard lives at #/admin. It isn't linked anywhere, and it's
// loaded only when opened, so the counter page doesn't download Firebase Auth.
// Access is enforced by the database rules, not by keeping the URL quiet.
const AdminApp = lazy(() => import('./admin/AdminApp.tsx'))

const isAdminRoute = () => /^#\/admin\/?$/.test(window.location.hash)

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

/** Shows the counter, or the admin dashboard at #/admin. */
export default function Root() {
  const showAdmin = useSyncExternalStore(subscribeToHash, isAdminRoute)
  return showAdmin ? (
    <Suspense fallback={null}>
      <AdminApp />
    </Suspense>
  ) : (
    <App />
  )
}
