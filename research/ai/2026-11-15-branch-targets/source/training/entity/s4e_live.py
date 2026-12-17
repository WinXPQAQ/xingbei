"""Live K16 on the very same rosters, starts and mirror seeds as S4-E harvest."""
from s4e_adaptive import SEED, BASE, D, SHA, FOCUS, sha256_file
from s4d_live import run, srv, build_harvest_configs

if __name__=='__main__':
    assert sha256_file(BASE)==SHA
    preset=srv.SEARCH_PRESETS['deep']
    assert (preset['horizon'],preset['samples'])==(12,16)
    jobs=[]
    for i in range(5):
        jobs.extend(build_harvest_configs(30,SEED+i*1000,'v3.6-search',
                    synergy_fraction=.5,focus_fraction=.25,focus_heroes=FOCUS.split(',')))
    run(jobs,('B',),D,preset,SEED)
