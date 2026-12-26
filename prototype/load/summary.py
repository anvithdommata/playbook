import json,sys
for f in sys.argv[1:]:
    print('==',f.split('/')[-1])
    for l in open(f,encoding='utf8'):
        if not l.startswith('{'): 
            if l.strip(): print(l.strip()[:200]); continue
            continue
        d=json.loads(l)
        if 'scenarios' in d:
            for k,s in d['scenarios'].items():
                w=s['wait'] or {}; lat=s['latency'] or {}
                print(f"{k:8} sent {s['requests']} never_sent {s['never_sent']} failed {100*(s['failed'] or 0):.2f}%  wait med {w.get('med',0):.0f} p95 {w.get('p(95)',0):.0f} p99 {w.get('p(99)',0):.0f} max {w.get('max',0):.0f} ms")
            print('   ',d['totals']['by_status'],'pick_seen',d['totals'].get('pick_seen'),{k:v for k,v in d['totals'].items() if k.startswith('socket')})
        elif 'peak' in d: print('   ',' '.join(f"{k} {v['cpu']:.0f}%/{v['mem']}MB" for k,v in d['peak'].items()),[k+' '+v for k,v in d['alive'].items() if v!='running oom=false'],[x[:120] for x in d['log'] if 'Local:' not in x][:4])
        elif 'peakCpuPct' in d: print('   app cpu',d['peakCpuPct'],'mem',d['peakMemMB'],'db cpu',d.get('peakDbCpuPct'),'db mem',d.get('peakDbMemMB'),d['alive'],[x[:120] for x in d['log'][-2:]])
        else: print('   ',l.strip()[:500])
