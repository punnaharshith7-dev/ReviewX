import React, { useEffect, useState } from 'react'
import { Activity, Aperture, Archive, BarChart3, Braces, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, Clipboard, CodeXml, Download, ExternalLink, FileCode2, Files, FlaskConical, FolderGit2, Github, GitBranch, GitPullRequest, History, ListChecks, LockKeyhole, LogOut, MessageSquareCode, Play, Plus, Search, ShieldCheck, SlidersHorizontal, Terminal, Upload, X } from 'lucide-react'
import { api, Brand, Dialog, post, Spinner } from './ui'

const navTo = view => { location.hash = view }
const currentView = () => location.hash.slice(1) || 'queue'
const dateText = time => new Date(time * 1000).toLocaleString(undefined, { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' })

function Lookup({ query, change, placeholder }) {
  return <label className="lookup"><Search size={17}/><input aria-label={placeholder} placeholder={placeholder} value={query} onChange={e => change(e.target.value)}/>{query && <button aria-label="Clear search" onClick={() => change('')}><X size={14}/></button>}</label>
}

function Empty({ icon: Icon = Search, title, children }) {
  return <div className="empty"><Icon size={27}/><h3>{title}</h3>{children && <p>{children}</p>}</div>
}

function Queue({ user, start, busy, settings }) {
  const [repos, setRepos] = useState([])
  const [repo, setRepo] = useState('')
  const [repoPage, setRepoPage] = useState(1)
  const [repoMore, setRepoMore] = useState(false)
  const [prPage, setPrPage] = useState(1)
  const [pulls, setPulls] = useState([])
  const [more, setMore] = useState(false)
  const [query, setQuery] = useState('')
  const [loadingRepo, setLoadingRepo] = useState(true)
  const [loadingPr, setLoadingPr] = useState(false)
  const [err,setErr] = useState('')
  const [retry,setRetry] = useState(0)
  useEffect(() => {
    let live = true; setLoadingRepo(true); setErr('')
    api('/repos?page='+repoPage).then(data => {
      if (!live) return
      setRepos(prev => [...new Map([...(repoPage===1 ? [] : prev), ...data.items].map(r => [r.name,r])).values()])
      setRepo(prev => prev || data.items[0]?.name || ''); setRepoMore(data.more)
    }).catch(e => {if(live) setErr(e.message)}).finally(() => {if(live) setLoadingRepo(false)})
    return () => {live=false}
  },[repoPage,retry])
  useEffect(() => {
    if (!repo) return
    let live = true; setLoadingPr(true); setErr('')
    api('/pulls?' + new URLSearchParams({repo,page:prPage})).then(data => {
      if(!live) return
      setPulls(prev => [...new Map([...(prPage===1 ? [] : prev), ...data.items].map(p => [p.number,p])).values()]); setMore(data.more)
    }).catch(e => {if(live) setErr(e.message)}).finally(() => {if(live) setLoadingPr(false)})
    return () => {live=false}
  },[repo,prPage,retry])
  const filtered = pulls.filter(p => (p.title+' '+p.number+' '+p.author).toLowerCase().includes(query.toLowerCase()))
  return <>
    <div className="eyebrow"><i/>{user.demo ? 'SAMPLE WORKSPACE' : 'GITHUB WORKSPACE'}</div><h1>Review <em>queue.</em></h1>
    <p className="page-intro">{user.demo ? 'Explore a fictional repository. Its two pull requests include a regression and a passing health check.' : 'Choose a repository and inspect the changes in an open pull request.'}</p>
    {err && <div className="alert" role="alert">{err} <button onClick={() => setRetry(retry+1)}>Retry</button></div>}
    <section className="panel"><div className="panel-head"><h2><FolderGit2 size={19}/> Repository</h2>{user.demo && <span className="small-tag">Sample</span>}</div>
      <div className="repo-select"><div className="select-wrap"><select aria-label="Repository" value={repo} disabled={loadingRepo || busy} onChange={e => {setPulls([]); setMore(false); setRepo(e.target.value); setPrPage(1); setQuery('')}}>
        {!repos.length && <option value="">{loadingRepo ? 'Loading repositories…':'No accessible repositories'}</option>}
        {repos.map(r => <option key={r.name} value={r.name}>{r.name}{r.private ? ' · private' : ''}</option>)}</select><ChevronDown size={16}/></div>
      {repoMore && <button className="text-button" disabled={loadingRepo} onClick={() => setRepoPage(repoPage+1)}>Load more repositories</button>}
      <button className="text-button" onClick={settings}><SlidersHorizontal size={15}/> Configure review</button></div></section>
    <section className="panel"><div className="panel-head wrap"><h2><GitPullRequest size={19}/> Open pull requests</h2><Lookup query={query} change={setQuery} placeholder="Filter pull requests"/></div>
      {loadingPr && !pulls.length ? <div className="empty"><Spinner/> Loading pull requests…</div> : filtered.length ? filtered.map(p => <div className="pr-row" key={p.number}><span className="pr-icon"><GitPullRequest size={22}/></span>
        <div className="pr-info"><span className="mono accent">#{p.number}</span><h3>{p.title}</h3><div className="meta"><span>@{p.author}</span><span><GitBranch size={13}/>{p.branch}</span></div></div>
        <button className="button soft compact" disabled={Boolean(busy)} onClick={() => start(repo,p.number,'off')}>{busy===p.number ? <Spinner/>:<ScanGlyph/>}{busy===p.number ? 'Reviewing…':'Analyze PR'}</button></div>) : <Empty title={query ? 'No matching pull requests' : 'No open pull requests'}>{query ? 'Try a different number, title, or author.' : 'Choose another repository or open a pull request on GitHub.'}</Empty>}
      {more && <button className="more" disabled={loadingPr} onClick={() => setPrPage(prPage+1)}>Load more pull requests</button>}
    </section>
    <p className="footnote"><LockKeyhole size={15}/>{user.demo ? 'Demo reviews stay in this sample workspace.' : user.ai ? 'Analyzing sends selected patch excerpts to the configured AI provider. You choose which comments reach GitHub.' : 'Built-in checks are enabled. Add an LLM API key on the server to enable contextual AI review.'}</p>
  </>
}

function ScanGlyph() { return <Aperture size={15}/> }

function HistoryView({ rows }) {
  const [query,setQuery] = useState('')
  const filtered = rows.filter(r => (r.title+' '+r.repo+' '+r.number).toLowerCase().includes(query.toLowerCase()))
  return <><div className="eyebrow"><History size={15}/> WORKSPACE ARCHIVE</div><h1>Review <em>history.</em></h1><p className="page-intro">Reopen a saved review, its findings, and the latest sandbox result.</p>
    <section className="panel"><div className="panel-head wrap"><h2><Archive size={18}/> Saved reviews</h2><Lookup query={query} change={setQuery} placeholder="Search review history"/></div>
    {filtered.length ? filtered.map(r => <button className="history-row" key={r.id} onClick={() => navTo('review/'+r.id)}><span className="pr-icon"><GitPullRequest size={21}/></span><span className="pr-info"><small>#{r.number} · {r.repo}</small><strong>{r.title}</strong><small>{dateText(r.created)} · {r.count} findings</small></span><ChevronRight size={18}/></button>) : <Empty icon={History} title={query ? 'No matching reviews':'No saved reviews yet'}>{query ? 'Try another title or repository.' : 'Analyze a pull request to save your first review.'}</Empty>}</section></>
}

function CodebaseView() {
  const [report,setReport]=useState(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [filter,setFilter]=useState('all')
  const [query,setQuery]=useState('')
  const [tab,setTab]=useState('Overview')
  const [filename,setFilename]=useState('')
  async function upload(event) {
    const file=event.target.files?.[0]
    if(!file)return
    setBusy(true);setError('');setReport(null);setFilename(file.name)
    try {
      const data=new FormData();data.append('file',file)
      const response=await fetch('/api/codebase/analyze',{method:'POST',headers:{'X-ReviewX-Request':'studio'},body:data})
      const result=await response.json()
      if(!response.ok)throw new Error(result.detail||'Could not analyze this project ZIP.')
      setReport(result)
    } catch(e){setError(e.message)}finally{setBusy(false);event.target.value=''}
  }
  const matching=(report?.issues||[]).filter(item=>(filter==='all'||item.severity===filter)&&(item.path+' '+item.title+' '+item.category).toLowerCase().includes(query.toLowerCase()))
  return <><div className="eyebrow"><BarChart3 size={15}/> PROJECT INTELLIGENCE</div><h1>Codebase <em>analysis.</em></h1><p className="page-intro">Upload a ZIP of your project for language, folder, line count and code issue statistics.</p>
    {!report&&<section className="panel analyzer-upload"><label className="upload-zone"><input type="file" accept=".zip,application/zip" onChange={upload} disabled={busy}/><span className="upload-icon">{busy?<Spinner/>:<Upload size={25}/>}</span><strong>{busy?'Analyzing your project…':'Choose a project ZIP'}</strong><span>We scan source and text files for structure, statistics and common issues.</span><span className="small-tag">ZIP · up to 24 MB · files stay in this workspace</span></label></section>}
    {error&&<div className="alert" role="alert">{error}</div>}
    {report&&<><div className="analyzer-report-head"><div><span className="small-tag">ANALYZED ARCHIVE</span><h2>{filename}</h2><p>{report.summary.files.toLocaleString()} files · {report.summary.folders.toLocaleString()} folders</p></div><label className="button ghost compact"><Upload size={15}/> Analyze another<input type="file" accept=".zip,application/zip" onChange={upload} hidden disabled={busy}/></label></div>
      <div className="stats analyzer-stats">{[[Files,'Files',report.summary.files],[FolderGit2,'Folders',report.summary.folders],[CodeXml,'Total lines',report.summary.lines],[Braces,'Lines of code',report.summary.loc],[MessageSquareCode,'Potential issues',report.issue_count],[Activity,'TODO markers',report.summary.todo]].map(([Icon,label,value])=><div key={label}><Icon size={18}/><span>{label}</span><strong>{value.toLocaleString()}</strong></div>)}</div>
      <div className="review-toolbar"><div className="view-tabs" role="group" aria-label="Codebase report section">{[['Overview',BarChart3],['Issues',ShieldCheck],['Files',Files]].map(([name,Icon])=><button key={name} className={tab===name?'active':''} onClick={()=>setTab(name)}><Icon size={15}/>{name}{name==='Issues'?' ('+report.issue_count+')':''}</button>)}</div><button className="icon-button" title="Export codebase report" aria-label="Export codebase report" onClick={()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='reviewx-codebase-report.json';a.click();URL.revokeObjectURL(url)}}><Download size={17}/></button></div>
      {tab==='Overview'&&<div className="analyzer-columns"><section className="panel"><div className="panel-head"><h2><Braces size={17}/> Languages</h2></div>{report.languages.length?report.languages.map(lang=><div className="language-row" key={lang.name}><span>{lang.name}</span><span className="language-bar"><i style={{width:Math.max(2,lang.share)+'%'}}/></span><strong>{lang.files}</strong><small>{lang.share}%</small></div>):<Empty title="No recognized languages"/>}</section><section className="panel"><div className="panel-head"><h2><FolderGit2 size={17}/> Largest files</h2></div>{report.largest_files.slice(0,8).map(item=><div className="analyzer-list-row" key={item.path}><code>{item.path}</code><span>{item.lines.toLocaleString()} lines</span></div>)}</section><section className="panel analyzer-wide"><div className="panel-head"><h2><FolderGit2 size={17}/> Folder distribution</h2></div>{report.folders.length?report.folders.slice(0,12).map(item=><div className="analyzer-list-row" key={item.path}><code>{item.path}/</code><span>{item.files} files</span></div>):<p className="analyzer-note">No nested project folders found.</p>}<p className="analyzer-note">Also scanned {report.summary.blank_lines.toLocaleString()} blank lines and {report.summary.comment_lines.toLocaleString()} comment lines. Largest-file and extension details are included in the exported report.</p></section></div>}
      {tab==='Issues'&&<section className="panel"><div className="panel-head wrap"><h2><ShieldCheck size={18}/> Review findings</h2><div className="codebase-filters"><div className="select-wrap short"><select aria-label="Filter issues by severity" value={filter} onChange={e=>setFilter(e.target.value)}>{['all','High','Medium','Low'].map(x=><option key={x} value={x}>{x==='all'?'All levels':x+' severity'}</option>)}</select><ChevronDown size={14}/></div><Lookup query={query} change={setQuery} placeholder="Filter code issues"/></div></div>{matching.length?matching.map((item,i)=><article className="finding" key={item.path+item.line+item.title+i}><div className="finding-head"><span className={'severity '+item.severity.toLowerCase()}>{item.severity}</span><span className="type">{item.category}</span><span className="file-link">{item.path}:{item.line}</span></div><h3>{item.title}</h3><p>{item.fix}</p></article>):<Empty icon={ShieldCheck} title={report.issue_count?'No matching issues':'No common issues detected'}>This scan uses language aware rules and source statistics. It is not a substitute for a language specific linter.</Empty>}</section>}
      {tab==='Files'&&<section className="panel"><div className="panel-head"><h2><Files size={17}/> File inventory</h2><span className="small-tag">{report.file_rows.length} files</span></div><div className="file-inventory">{report.file_rows.map(item=><div className="analyzer-list-row" key={item.path}><code>{item.path}</code><span>{item.language}</span><span>{item.lines} lines</span></div>)}</div></section>}
      {report.truncated&&<p className="footnote">The on screen issue list is limited to 500 findings. Export the JSON report for complete file metrics.</p>}
    </>}
  </>
}

function SettingsView({ user, refresh }) {
  const [model,setModel]=useState(user.llm_model||'gpt-4o-mini')
  const [base,setBase]=useState(user.llm_base_url||'https://api.openai.com/v1')
  const [key,setKey]=useState('')
  const [busy,setBusy]=useState(false)
  const [message,setMessage]=useState('')
  async function save(event) {
    event.preventDefault();setBusy(true);setMessage('')
    try {
      const payload={llm_model:model,llm_base_url:base,llm_api_key:key.trim()||null}
      const result=await api('/settings',{method:'PUT',body:JSON.stringify(payload)})
      refresh(result);setKey('');setMessage('AI provider settings saved.')
    } catch(e) {setMessage(e.message)}
    finally {setBusy(false)}
  }
  return <><div className="eyebrow"><SlidersHorizontal size={15}/> WORKSPACE CONFIGURATION</div><h1>Review <em>settings.</em></h1><p className="page-intro">Configure the AI provider and check your GitHub and test runner connections.</p>
    <section className="panel settings-panel"><div className="panel-head"><h2><Github size={18}/> Integrations</h2></div>
      <div className="integration-row"><span className="integration-icon"><Github size={18}/></span><span><strong>GitHub</strong><small>{user.demo?'Demo repository available':user.connected?'Connected as @'+user.login:'Not connected'}</small></span><span className={'connection-tag '+(user.connected?'ready':'')}>{user.connected?'Connected':'Unavailable'}</span></div>
      <div className="integration-row"><span className="integration-icon"><FlaskConical size={18}/></span><span><strong>Docker test runner</strong><small>Runs repository tests in an isolated container</small></span><span className={'connection-tag '+(user.sandbox?'ready':'')}>{user.sandbox?'Ready':'Not configured'}</span></div>
      <div className="integration-row"><span className="integration-icon"><Aperture size={18}/></span><span><strong>AI code review</strong><small>Contextual findings for changed lines</small></span><span className={'connection-tag '+(user.ai?'ready':'')}>{user.ai?'Ready':'Add provider key'}</span></div>
    </section>
    <form className="panel settings-form" onSubmit={save}><div className="panel-head"><h2><Aperture size={18}/> AI provider</h2></div><div className="settings-fields">
      <label>OpenAI API key <input type="password" autoComplete="new-password" value={key} onChange={e=>setKey(e.target.value)} placeholder={user.ai?'Saved securely · enter a new key to replace':'Paste your OpenAI API key · sk-…'} /></label>
      <div className="settings-pair"><label>Model <input value={model} onChange={e=>setModel(e.target.value)} placeholder="gpt-4o-mini" required/></label><label>API base URL <input type="url" value={base} onChange={e=>setBase(e.target.value)} placeholder="https://api.openai.com/v1" required/></label></div>
      <p>For OpenAI, create an API key in the OpenAI developer platform. This is separate from your ChatGPT password or subscription. Other OpenAI compatible providers can also be configured here. Your key is encrypted on this server and never returned to the browser.</p>
      {message&&<div className="alert" role="status">{message}</div>}<button className="button orange compact" disabled={busy}>{busy?<Spinner/>:<Check size={16}/>} Save AI settings</button>
    </div></form>
    <section className="panel settings-panel"><div className="panel-head"><h2><LockKeyhole size={18}/> GitHub access</h2></div><div className="settings-fields"><p>Connect with a fine grained GitHub token scoped to selected repositories. Grant Pull requests read for analysis, Contents read for sandbox tests, and Pull requests write to publish comments.</p>
      {user.demo?<p>Sample workspace is disabled. Sign in with GitHub to connect your repositories.</p>:<a className="button ghost compact" href="/signin"><Github size={15}/> Manage GitHub connection</a>}
    </div></section>
  </>
}

function downloadReview(review) {
  const text = ['# '+review.title, review.repo+' #'+review.number+' · '+review.sha, review.engine,
    ...review.notes,...review.findings.flatMap(f => ['\n## '+f.title, f.severity+' · '+f.path+':'+f.line, f.detail, 'Suggested fix: '+f.fix]),
    ...(review.test ? ['\n## Sandbox tests', review.test.status, review.test.output] : [])].join('\n\n')
  const url = URL.createObjectURL(new Blob([text], {type:'text/markdown'}))
  const anchor = document.createElement('a'); anchor.href=url; anchor.download='reviewx-pr-'+review.number+'.md'; anchor.click()
  setTimeout(() => URL.revokeObjectURL(url),1000)
}

function ReviewDetail({ review, setReview, user, notify }) {
  const [tab,setTab] = useState('Findings')
  const [severity,setSeverity] = useState('all')
  const [chosen,setChosen] = useState(() => review.publication && review.published_ids ? review.published_ids : review.findings.slice(0,50).map(f => f.id))
  const [path,setPath] = useState(review.files[0]?.filename || '')
  const [suite,setSuite] = useState(review.test?.suite || 'python')
  const [busy,setBusy] = useState('')
  const [confirm,setConfirm] = useState(false)
  const [copied,setCopied] = useState('')
  const file = review.files.find(f => f.filename===path)
  const selected = review.findings.filter(f => chosen.includes(f.id))
  const published = review.publication && review.publication !== 'pending'
  const visible = review.findings.filter(f => severity==='all' || f.severity===severity)
  async function act(action, body) {
    setBusy(action); notify('')
    try { setReview(await post('/reviews/'+review.id+'/'+action,body)); setConfirm(false) }
    catch(e) { setConfirm(false); notify(e.message) } finally { setBusy('') }
  }
  function toggle(id) {
    if(!chosen.includes(id) && chosen.length>=50) { notify('Select up to 50 findings per review.'); return }
    setChosen(prev => prev.includes(id) ? prev.filter(x=>x!==id) : [...prev,id])
  }
  return <><button className="text-button back" onClick={() => navTo('queue')}><ChevronLeft size={16}/> Review queue</button>
    <div className="eyebrow"><GitPullRequest size={15}/> PULL REQUEST #{review.number}</div><h1 className="report-title">{review.title}</h1>
    <div className="meta report-meta"><span><FolderGit2 size={14}/>{review.repo}</span><span><GitBranch size={14}/>{review.pull.branch}</span><span className="mono">{review.sha.slice(0,7)}</span></div>
    <div className="stats">{[[Activity,'Findings',review.findings.length],[Files,'Changed files',review.total_files],[FlaskConical,'Sandbox',review.test?.status || 'Not run']].map(([Icon,label,value]) => <div key={label}><Icon size={19}/><span>{label}</span><strong>{value}</strong></div>)}</div>
    <div className="review-toolbar"><div className="view-tabs" role="group" aria-label="Review section">{[['Findings',ListChecks],['Diff',CodeXml],['Tests',Terminal]].map(([label,Icon]) => <button key={label} className={tab===label ? 'active':''} aria-pressed={tab===label} onClick={()=>setTab(label)}><Icon size={16}/>{label}</button>)}</div>
      <button className="icon-button" title="Export Markdown review" aria-label="Export Markdown review" onClick={()=>downloadReview(review)}><Download size={18}/></button></div>
    {tab==='Findings' && <section className="panel"><div className="panel-head wrap"><h2><Aperture size={18}/>{review.engine}</h2><div className="select-wrap short"><select aria-label="Filter by severity" value={severity} onChange={e=>setSeverity(e.target.value)}>{['all','high','medium','low'].map(s=><option value={s} key={s}>{s==='all'?'All severities':s+' severity'}</option>)}</select><ChevronDown size={14}/></div></div>
      {visible.map(f=><article key={f.id} className="finding"><div className="finding-head"><input type="checkbox" aria-label={'Include '+f.title} checked={chosen.includes(f.id)} disabled={Boolean(published)} onChange={()=>toggle(f.id)}/><span className={'severity '+f.severity}>{f.severity}</span><span className="type">{f.category}</span><button className="file-link" onClick={()=>{setPath(f.path);setTab('Diff')}}>{f.path}:{f.line}</button></div><h3>{f.title}</h3><p>{f.detail}</p><div className="fix"><span><CheckCheck size={15}/> Suggested fix</span><p>{f.fix}</p>{f.replacement!=null && f.replacement!=='' && <div className="replacement"><code>{f.replacement}</code><button aria-label="Copy suggested code" onClick={async()=>{try {await navigator.clipboard.writeText(f.replacement);setCopied(f.id)} catch {notify('Copy is unavailable in this browser. Select and copy the suggested code.')}}}>{copied===f.id?<Check size={15}/>:<Clipboard size={15}/>}</button></div>}</div></article>)}
      {!visible.length && <Empty icon={ShieldCheck} title={review.findings.length ? 'No findings at this severity':'No findings in the reviewed lines'}>{review.findings.length ? 'Select another severity to see more findings.':'Review coverage and run the tests before making a merge decision.'}</Empty>}
      <div className="publish-bar">{published ? <><span className="success"><Check size={16}/>{user.demo?'Demo review saved':'Review published'}</span>{!user.demo && <a className="text-button" href={review.publication} target="_blank" rel="noreferrer">View on GitHub <ExternalLink size={14}/></a>}</> : <><small>{selected.length} selected</small><button className="button orange compact" disabled={!selected.length||Boolean(busy)} onClick={()=>setConfirm(true)}><MessageSquareCode size={16}/> Preview comments</button></>}</div>
    </section>}
    {tab==='Diff' && <section className="panel"><div className="panel-head wrap"><h2><FileCode2 size={18}/> Changed files</h2><div className="select-wrap"><select aria-label="Changed file" value={path} onChange={e=>setPath(e.target.value)}>{review.files.map(f=><option key={f.filename}>{f.filename}</option>)}</select><ChevronDown size={14}/></div></div>
      {file && <><div className="diff-meta"><span>{file.status}</span><b>+{file.additions}</b><b>−{file.deletions}</b></div>{file.patch ? <div className="diff-code" tabIndex={0} aria-label="Unified diff">{file.patch.split('\n').map((line,i)=><pre className={line.startsWith('+')?'add':line.startsWith('-')?'del':line.startsWith('@@')?'hunk':''} key={i}>{line || ' '}</pre>)}</div> : <Empty icon={Files} title="Patch unavailable">GitHub may omit binary or large patches. Sensitive file contents are excluded.</Empty>}{file.partial && <p className="panel-note">Partial diff coverage for this file.</p>}</>}</section>}
    {tab==='Tests' && <section className="panel"><div className="panel-head"><h2><FlaskConical size={18}/> Test sandbox</h2><span className="small-tag">Docker</span></div><div className="sandbox-body"><h3>Test this revision.</h3><p>Run the repository's existing suite in a disposable container. The runner includes pytest and Node's test runner, with networking disabled.</p>
      <div className="test-controls"><div className="select-wrap"><select aria-label="Test suite" value={suite} disabled={Boolean(busy)} onChange={e=>setSuite(e.target.value)}><option value="python">Python · pytest</option><option value="node">Node · node --test</option></select><ChevronDown size={14}/></div><button className="button orange compact" disabled={Boolean(busy) || !user.sandbox} onClick={()=>act('tests',{suite})}>{busy==='tests'?<Spinner/>:<Play size={15}/>} {busy==='tests'?'Running tests…':'Run tests'}</button></div>
      {!user.sandbox && <p className="notice">Start the Docker Compose stack to enable the test runner.</p>}
      {review.test && <div className="test-output"><span className={'severity '+(review.test.status==='passed'?'ok':'medium')}>{review.test.status}</span><small>{review.test.suite} · {review.test.seconds}s</small><pre>{review.test.output || 'The suite produced no output.'}</pre></div>}</div></section>}
    {review.notes.map(note=><p key={note} className="footnote"><Activity size={14}/>{note}</p>)}
    {confirm && <Dialog title={user.demo?'Preview sample review':'Publish review comments'} close={()=>{if(!busy)setConfirm(false)}}><p>{user.demo?'Save this comment preview in the demo workspace.': 'Post the selected findings to GitHub as one inline pull request review.'}</p><div className="confirm-dest"><Github size={16}/>{review.repo} #{review.number}</div><ul className="publish-list">{selected.map(f=><li key={f.id}><strong>{f.title}</strong><small>{f.path}:{f.line}</small><p>{f.detail} {f.fix}</p>{f.replacement && <code>{f.replacement}</code>}</li>)}</ul><button className="button orange wide" disabled={Boolean(busy)} onClick={()=>act('publish',{ids:chosen})}>{busy?<Spinner/>:<MessageSquareCode size={16}/>} {user.demo?'Save demo review':'Post to GitHub'}</button></Dialog>}
  </>
}

export default function Studio({ user, home, signOut, updateUser }) {
  const [view,setView] = useState(currentView)
  const [history,setHistory] = useState([])
  const [review,setReview] = useState(null)
  const [busy,setBusy] = useState(null)
  const [error,setError] = useState('')
  const [retry,setRetry] = useState(0)
  const [exit,setExit] = useState(false)
  useEffect(()=>{const change=()=>{setView(currentView());setError('');window.scrollTo(0,0)};window.addEventListener('hashchange',change);return()=>window.removeEventListener('hashchange',change)},[])
  useEffect(()=>{let live=true;api('/reviews').then(rows=>{if(live)setHistory(rows)}).catch(e=>{if(live)setError(e.message)});return()=>{live=false}},[view,retry])
  useEffect(()=>{
    if(!view.startsWith('review/'))return
    let live=true
    api('/reviews/'+encodeURIComponent(view.slice(7))).then(r=>{if(live)setReview(r)}).catch(e=>{if(live)setError(e.message)})
    return()=>{live=false}
  },[view,retry])
  async function start(repo,number,suite) {
    setBusy(number);setError('')
    try {
      let data=await post('/reviews',{repo,number})
      if(suite !== 'off') {
        try {data=await post('/reviews/'+data.id+'/tests',{suite})}
        catch(e) {data={...data, notes:[...data.notes,'Sandbox run could not finish. '+e.message]}}
      }
      setReview(data);navTo('review/'+data.id)
    }
    catch(e){setError(e.message)}finally{setBusy(null)}
  }
  return <div className="studio"><aside className="sidebar"><Brand onClick={home}/><div className="sidebar-label">WORKSPACE</div><nav aria-label="Workspace navigation">
    {[['queue',GitPullRequest,'Review queue'],['history',History,'Review history'],['codebase',BarChart3,'Codebase analysis'],['settings',SlidersHorizontal,'Settings'],...(review?[['review/'+review.id,FileCode2,'Current review']]:[])].map(([key,Icon,label])=><button key={key} className={key===view?'active':''} onClick={()=>navTo(key)}><Icon size={17}/>{label}</button>)}</nav>
    <div className="side-bottom"><span className="avatar">{user.demo?'D':user.login[0].toUpperCase()}</span><span><strong>{user.login}</strong><small>{user.demo?'Demo workspace':'GitHub account'}</small></span><button className="icon-button" aria-label="Sign out" onClick={()=>setExit(true)}><LogOut size={17}/></button></div></aside>
    <div className="studio-main"><header className="studio-bar"><span><Aperture size={15}/> Review studio</span><span className="mono">{user.demo?'DEMO MODE':'CONNECTED'}</span></header><main id="main-content" className="studio-content">
      {error && <div className="alert" role="alert">{error} <button onClick={()=>{setError('');setRetry(retry+1)}}>Dismiss and refresh</button></div>}
      {user.demo&&<div className="alert" role="alert">Demo workspace is disabled. Sign out and connect your GitHub account to continue.</div>}
      {view==='history'?<HistoryView rows={history}/>:view==='codebase'?<CodebaseView/>:view==='settings'?<SettingsView user={user} refresh={updateUser}/>:view.startsWith('review/') ? review?.id===view.slice(7)?<ReviewDetail key={review.id} review={review} setReview={setReview} user={user} notify={setError}/>:!error&&<div className="empty"><Spinner/> Loading review…</div>:<Queue user={user} start={start} busy={busy} settings={()=>navTo('settings')}/>}
    </main></div>{exit && <Dialog title="Leave this workspace?" close={()=>setExit(false)}><p>{user.demo?'This clears your sample reviews. You can open a fresh demo at any time.':'Your saved reviews will be available the next time you sign in.'}</p><button className="button orange wide" onClick={async()=>{try{await signOut()}catch(e){setError(e.message);setExit(false)}}}><LogOut size={16}/> Sign out</button></Dialog>}</div>
}
