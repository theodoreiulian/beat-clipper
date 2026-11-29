import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { BetaBanner } from './components/BetaBanner'
import { GeneratorPage } from './pages/GeneratorPage'

const LINKS = [
  { to: '/', label: 'Generate' },
  { to: '/clips', label: 'My clips' },
  // The owner's tagging tool for the committed library; never in the public build.
  ...(import.meta.env.DEV ? [{ to: '/tag', label: 'Library' }] : []),
]

export function App() {
  const onGenerator = useLocation().pathname === '/'
  return (
    <div className="app">
      <BetaBanner />
      <nav className="bar">
        <div className="bar__nav">
          {LINKS.map(({ to, label }, i) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) => `bar__link${isActive ? ' active' : ''}`}
            >
              <span className="lamp" />
              <span className="bar__index">0{i + 1}</span> {label}
            </NavLink>
          ))}
        </div>
      </nav>
      <main className="main">
        {/* Kept mounted behind the other pages: leaving to add a clip must not
            throw away the dropped beat, or the edit in progress. */}
        <div hidden={!onGenerator}>
          <GeneratorPage active={onGenerator} />
        </div>
        <Outlet />
      </main>
    </div>
  )
}
