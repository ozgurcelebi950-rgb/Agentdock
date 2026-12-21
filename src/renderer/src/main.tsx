import { createRoot } from 'react-dom/client'
import { App } from './App'
import { boot, toast } from './store'
import './styles.css'

createRoot(document.getElementById('root')!).render(<App />)
boot().catch((error: Error) => toast(error.message, 'error'))
