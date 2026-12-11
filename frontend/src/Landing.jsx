import React, { useEffect, useRef, useState } from 'react'
import { Activity, Aperture, AudioLines, Braces, Check, CirclePlay, CodeXml, Crosshair, FileCode2, FlaskConical, Focus, Github, GitPullRequest, Layers3, LockKeyhole, Menu, MessageSquareCode, Play, RotateCcw, ScanLine, ShieldCheck, Terminal, X } from 'lucide-react'
import { Brand } from './ui'
import DepthSwarm from './components/DepthSwarm'
import TextEngine from 'spring-text-engine'

const scenes = [
  { label: 'The review lens', cue: 'PULL REQUEST INTELLIGENCE', first: 'See it before', last: 'you merge.', description: 'An AI code reviewer for GitHub. Catch bugs, surface security risks, and test suggested fixes before your next merge.' },
  { label: 'The changed line', cue: 'CONTEXTUAL CODE REVIEW', first: 'Read between', last: 'the lines.', description: 'Follow each finding to the exact changed line. See what went wrong, why it matters, and how to fix it.' },
  { label: 'The test room', cue: 'ISOLATED TEST EXECUTION', first: 'Put the diff', last: 'to the test.', description: 'Run the pull request in an isolated Docker sandbox. Read the test output beside your findings before posting to GitHub.' },
]
const examples = [
  { tab: 'Security', icon: ShieldCheck, file: 'src/client.py', severity: 'High', line: 25, title: 'TLS verification is disabled', explanation: 'This request accepts certificates it cannot authenticate. Enable verification to keep the connection trusted.', code: 'return requests.get(url, verify=False)', fix: 'return requests.get(url, verify=True)' },
  { tab: 'Bugs', icon: Activity, file: 'src/deploy.py', severity: 'Medium', line: 17, title: 'Mutable default leaks state', explanation: 'Python reuses the same list across calls. Create a fresh queue each time the caller omits it.', code: 'def enqueue(job, queue=[]):', fix: 'def enqueue(job, queue=None):\n    if queue is None:\n        queue = []' },
  { tab: 'Code quality', icon: CodeXml, file: 'web/status.js', severity: 'Low', line: 8, title: 'Debugger statement left in production', explanation: 'A developer-tools session can pause here during normal use. Remove the breakpoint before shipping.', code: 'debugger;', fix: '// Remove the debugger statement.' },
]

function Opening({ onFinish }) {
  const ref = useRef(null)
  const [shot,setShot]=useState(0)
  useEffect(() => {
    const dlg = ref.current
    dlg.showModal()
    const timer = setTimeout(onFinish, 3600)
    return () => { clearTimeout(timer); dlg.close() }
  }, [onFinish])
  useEffect(()=>{const shots=[setTimeout(()=>setShot(1),1300),setTimeout(()=>setShot(2),2450)];return()=>shots.forEach(clearTimeout)},[])
  return <dialog ref={ref} className="opening" aria-label="ReviewX opening film" onCancel={onFinish}>
    <div className={'opening-image '+(shot===0?'current':'')}/><div className={'opening-shot opening-shot-2 '+(shot===1?'current':'')}/><div className={'opening-shot opening-shot-3 '+(shot===2?'current':'')}/><div className="opening-matte"/>
    <div className="opening-top"><span><Aperture size={18}/> REVIEWX</span><button onClick={onFinish} autoFocus>Skip intro <X size={14}/></button></div>
    <div className="opening-titles"><span className="eyebrow"><i/> <span className="opening-cue">PULL REQUEST INTELLIGENCE</span></span><strong><span className="opening-title-1">Every line<br/><em>in focus.</em></span><span className="opening-title-2">See what<br/><em>changed.</em></span><span className="opening-title-3">Test it<br/><em>in safety.</em></span></strong><p>AI code review for GitHub.</p></div>
    <div className="opening-track"><i/></div>
  </dialog>
}

export default function Landing({ enter, openFilm, playFilm, finishFilm, message }) {
  const [scene, setScene] = useState(0)
  const [example, setExample] = useState(0)
  const [menu, setMenu] = useState(false)
  const landingRef=useRef(null)
  const current = scenes[scene], sample = examples[example]
  const swarmRef=useRef(null)
  useEffect(()=>{if(scene>0)swarmRef.current?.next()},[scene])
  useEffect(()=>{
    if(openFilm || window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
    const timer=window.setInterval(()=>setScene(previous=>(previous+1)%scenes.length),6500)
    return()=>window.clearInterval(timer)
  },[openFilm,scene])
  useEffect(()=>{
    if(matchMedia('(prefers-reduced-motion: reduce)').matches)return
    let frame=0,px=0,py=0
    const paint=()=>{
      cancelAnimationFrame(frame)
      frame=requestAnimationFrame(()=>{const hero=landingRef.current?.querySelector('.hero-art');if(!hero)return;const bounds=hero.getBoundingClientRect();const progress=Math.max(0,Math.min(1,(innerHeight-bounds.top)/(innerHeight+bounds.height)));hero.style.setProperty('--parallax-x',px+'px');hero.style.setProperty('--parallax-y',(py+progress*16-8)+'px')})
    }
    const pointer=event=>{px=Math.round((event.clientX/innerWidth-.5)*14);py=Math.round((event.clientY/innerHeight-.5)*9);paint()}
    const scroll=()=>paint()
    window.addEventListener('pointermove',pointer,{passive:true});window.addEventListener('scroll',scroll,{passive:true});paint()
    return()=>{cancelAnimationFrame(frame);window.removeEventListener('pointermove',pointer);window.removeEventListener('scroll',scroll)}
  },[])
  const nav = <><a href="#product" onClick={() => setMenu(false)}>Product</a><a href="#workflow" onClick={() => setMenu(false)}>Workflow</a><button onClick={enter}>Sign in</button></>
  return <main ref={landingRef} id="main-content" className="landing">
    {openFilm && <Opening onFinish={finishFilm}/>}
    <header className="site-header"><div className="site-width header-inner"><Brand/><nav className="desktop-nav" aria-label="Main navigation">{nav}</nav><div className="header-right">
      <button className="button header-cta" onClick={enter}><Github size={16}/> Open studio</button>
      <button className="icon-button menu-toggle" aria-expanded={menu} aria-label="Toggle navigation" onClick={() => setMenu(!menu)}>{menu ? <X/> : <Menu/>}</button>
    </div></div>{menu && <nav className="mobile-nav" aria-label="Mobile navigation">{nav}</nav>}</header>
    {message && <div className="site-width alert" role="alert">{message}</div>}
    <section className={'hero scene-' + scene} aria-label="ReviewX introduction">
      <div className="hero-art" aria-hidden="true"/><div className="hero-swarm" aria-hidden="true"><DepthSwarm pictures={['/aperture.webp','/trace.svg','/chamber.svg']} onEngine={engine=>{swarmRef.current=engine}} settings={{depthSource:'model',background:'#050506',light:'#ffb17c',lightAmount:.2}}/></div><div className="hero-shade" aria-hidden="true"/>
      <div className="site-width hero-inner">
        <div key={scene} className="hero-copy"><div className="eyebrow"><i/>{current.cue}</div>
          <TextEngine tag="h1" mode="always" overflow lineOut={{opacity:0,x:40}} lineIn={{opacity:1,x:0}} lineConfig={{tension:210,friction:26}} lineStagger={80} style={{justifyContent:'flex-start'}} key={scene}>{current.first} {current.last}</TextEngine>
          <p>{current.description}</p><div className="hero-actions"><button className="button orange" onClick={enter}><Github size={18}/> Get started</button>
        </div>
        </div>
        <div className="lens-target" aria-hidden="true"><i/><i/><i/><i/><span>+</span></div>
        <div className="hero-controls"><div className="scene-select" role="group" aria-label="Introduction scenes">
          {scenes.map((s,i) => <button key={s.label} className={scene === i ? 'active' : ''} aria-label={'Show ' + s.label} aria-pressed={scene === i} onClick={() => setScene(i)}><span/></button>)}
          <span className="scene-count">0{scene + 1} / 03</span><span className="scene-label">{current.label}</span></div>
          <button className="replay" onClick={playFilm}><RotateCcw size={14}/> Replay intro</button></div>
      </div>
    </section>
    <div className="capabilities"><div className="site-width cap-grid">{[[GitPullRequest,'GitHub integration'],[ScanLine,'AI code analysis'],[FlaskConical,'Sandbox testing'],[MessageSquareCode,'Inline reviews']].map(([Icon,label]) => <div key={label}><Icon size={20}/><span>{label}</span></div>)}</div></div>
    <section className="site-width product-section" id="product"><div className="section-head"><div><div className="eyebrow"><Focus size={15}/> THE REVIEW ENGINE</div><TextEngine tag="h2" mode="once" overflow lineOut={{opacity:0,x:40}} lineIn={{opacity:1,x:0}} lineConfig={{tension:210,friction:26}} lineStagger={80} style={{justifyContent:'flex-start'}}>Inside the <em>review.</em></TextEngine></div>
      <p>From a changed line to a fix you can act on. Explore a sample finding.</p></div>
      <div className="sample-console"><div className="console-head"><span><span className="lamp"/> Review inspector</span><span className="mono subdued">SAMPLE PR #128</span></div>
        <div className="sample-tabs" role="group" aria-label="Sample finding category">{examples.map(({tab, icon: Icon}, i) => <button key={tab} aria-pressed={example === i} className={example===i ? 'active' : ''} onClick={() => setExample(i)}><Icon size={16}/>{tab}</button>)}</div>
        <div className="sample-body"><div className="sample-code"><div className="code-path"><FileCode2 size={15}/>{sample.file}</div><div className="code-line minus"><span>−</span><code>{sample.code}</code></div><div className="code-line plus"><span>+</span><code>{sample.fix}</code></div></div>
        <div className="sample-finding"><span className={'severity ' + sample.severity.toLowerCase()}>{sample.severity} severity</span><TextEngine tag="h3" mode="once" overflow lineOut={{opacity:0,x:40}} lineIn={{opacity:1,x:0}} lineConfig={{tension:210,friction:26}} lineStagger={80}>{sample.title}</TextEngine><p>{sample.explanation}</p></div></div></div>
    </section>
    <section className="workflow" id="workflow"><div className="site-width"><div className="eyebrow"><Layers3 size={15}/> THE WORKFLOW</div><TextEngine tag="h2" mode="once" overflow lineOut={{opacity:0,x:40}} lineIn={{opacity:1,x:0}} lineConfig={{tension:210,friction:26}} lineStagger={80} style={{justifyContent:'flex-start'}}>From pull request to <em>reviewed.</em></TextEngine><div className="workflow-grid">
      {[[Github,'Connect a repository','Sign in with GitHub or use a fine-grained token. Pick a repository and an open pull request.'],
        [Crosshair,'Inspect the change','Review findings, examine the diff, and run Python or Node tests against the reviewed commit.'],
        [GitPullRequest,'Post your review','Choose the findings you want to share and publish them as inline comments on GitHub.']].map(([Icon,title,body]) => <article key={title}><Icon size={28}/><TextEngine tag="h3" mode="once" overflow lineOut={{opacity:0,x:40}} lineIn={{opacity:1,x:0}} lineConfig={{tension:210,friction:26}} lineStagger={80}>{title}</TextEngine><p>{body}</p></article>)}
    </div><button className="button dark" onClick={enter}><Aperture size={18}/> Open review studio</button></div></section>
    <footer className="site-width site-footer"><Brand/><span>AI code review for GitHub</span><button onClick={playFilm}><Play size={13}/> Replay opening</button></footer>
  </main>
}
