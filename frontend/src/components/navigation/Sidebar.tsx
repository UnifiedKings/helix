import { useEffect, useState } from 'react'
import { NavLink } from 'react-router-dom'
import type { User } from '../../api/types'
import { NavIcon, type IconName } from './NavIcon'

type UserProfile = { username: string; display_name: string; avatar_data_url: string; role: string }
const NAV_ITEMS: Array<{ to: string; label: string; icon: IconName }> = [
  { to: '/', label: 'Home', icon: 'home' }, { to: '/search', label: 'Search', icon: 'search' },
  { to: '/stations', label: 'Stations', icon: 'stations' }, { to: '/playlists', label: 'Playlists', icon: 'playlists' },
  { to: '/shares', label: 'Shares', icon: 'playlists' }, { to: '/history', label: 'History', icon: 'history' },
  { to: '/lobbies', label: 'Lobbies', icon: 'lobbies' }, { to: '/settings', label: 'Settings', icon: 'settings' },
]
const MOBILE_SECONDARY = new Set(['/shares', '/lobbies'])
function SidebarLink({ to, label, icon, onNavigate }: { to: string; label: string; icon: IconName; onNavigate?: () => void }) { return <NavLink to={to} className="side-link" onClick={onNavigate}><span className="side-icon"><NavIcon name={icon} /></span><span>{label}</span></NavLink> }
export function Sidebar({ user, onLogout, mobile = false, onNavigate }: { user: User | null; onLogout: () => void; mobile?: boolean; onNavigate?: () => void }) {
  const [canUpgrade, setCanUpgrade] = useState(false); const [profile, setProfile] = useState<UserProfile | null>(null)
  useEffect(() => { let cancelled=false; fetch('/capabilities',{credentials:'include'}).then(async r=>r.ok?r.json():null).then(p=>{if(!cancelled)setCanUpgrade(Boolean(p?.features?.quality_upgrades??p?.features?.subsonic_import))}).catch(()=>{if(!cancelled)setCanUpgrade(false)}); return()=>{cancelled=true} }, [user?.id])
  useEffect(() => { let cancelled=false; const load=()=>{ if(!user){setProfile(null);return} fetch('/api/user/settings/profile',{credentials:'include'}).then(async r=>r.ok?r.json() as Promise<UserProfile>:null).then(n=>{if(!cancelled&&n)setProfile(n)}).catch(()=>{if(!cancelled)setProfile(null)})}; load(); const listener=(e:Event)=>{const n=(e as CustomEvent<UserProfile>).detail;if(n)setProfile(n)}; window.addEventListener('helix-user-profile-updated',listener); return()=>{cancelled=true;window.removeEventListener('helix-user-profile-updated',listener)} }, [user?.id])
  const displayName=profile?.display_name?.trim()||user?.username||'Helix'; const avatar=profile?.avatar_data_url||''; const initial=displayName.slice(0,1).toUpperCase()
  const items = mobile ? NAV_ITEMS.filter(i => MOBILE_SECONDARY.has(i.to)) : NAV_ITEMS
  return <aside className="app-sidebar"><NavLink to="/" className="sidebar-brand" aria-label="Helix home"><span className="sidebar-brand-logo" aria-hidden="true"/><span>Helix</span></NavLink><nav className="side-nav" aria-label={mobile ? 'Additional navigation' : 'Main navigation'}>{items.map(i=><SidebarLink key={i.to}{...i} onNavigate={onNavigate}/>)}{canUpgrade?<SidebarLink to="/quality-upgrades" label="Quality Upgrades" icon="quality" onNavigate={onNavigate}/>:null}{user?.role==='admin'?<SidebarLink to="/admin/settings" label={mobile ? 'Admin Settings' : 'Admin'} icon="admin" onNavigate={onNavigate}/>:null}</nav><div className="sidebar-account-panel"><div className="sidebar-account-card"><button className="profile-placeholder sidebar-profile-avatar" type="button" title="Profile" aria-label="Profile">{avatar?<img src={avatar} alt="" style={{width:'100%',height:'100%',objectFit:'cover',display:'block'}}/>:<span aria-hidden="true">{initial}</span>}</button><div className="sidebar-account-copy"><strong>{displayName}</strong><span>{user?.role==='admin'?'Administrator':'User'}</span></div><button className="sidebar-account-chevron" type="button" onClick={onLogout} title="Log out" aria-label="Log out"><span aria-hidden="true">›</span></button></div></div></aside>
}
