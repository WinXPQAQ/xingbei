"""Per-hero policies selected by raw wins on complete development evaluations."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import tempfile


# Control caches and saved rollout reports are tied to the action semantics.
MENU_VERSION = 'hero-menus-v3.3'
# Starting heroes whose seat can change into another separately trained hero
# midgame (Sword Oath; Cardinal <-> Lawgiver in both directions).
SEAT_FORMS = {'swordChild': ('windSwordmaster',), 'cardinal': ('cardinal', 'lawgiver')}
# Non-starting specialists are trained from the seat that starts as this hero.
START_FORM = {'lawgiver': 'cardinal'}


def digest_file(path):
    result = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def atomic_write(path, value):
    with tempfile.NamedTemporaryFile('w', dir=path.parent, delete=False) as tmp:
        json.dump(value, tmp, sort_keys=True)
        tmp.flush()
        os.fsync(tmp.fileno())
    Path(tmp.name).replace(path)


class ChampionPool:
    def __init__(self, directory):
        self.directory = Path(directory).resolve()
        self.root = self.directory.parent
        self.directory.mkdir(exist_ok=True)
        self.index = self.directory/'current.json'
        self.cache = {}

    def descriptor(self, path, **fields):
        path = Path(path).resolve()
        return dict(path=str(path.relative_to(self.root)), sha256=digest_file(path), **fields)

    def publish(self, shared, records, menu_version=MENU_VERSION):
        # Each hero writes independently. Merge under one lock so simultaneous
        # record scores are not lost and readers see a complete six-seat lineup.
        with (self.directory/'lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            pool = json.loads(self.index.read_text()) if self.index.exists() else dict(shared=shared, heroes={})
            if not pool['shared'] or (shared is not None and shared != pool['shared']):
                raise ValueError('Shared policy differs from the champion pool')
            changed = not self.index.exists()
            for hero, (path, number, wins, games) in records.items():
                if games != 288 or not 0 <= wins <= games:
                    raise ValueError('Champion records require a complete 288-game evaluation')
                old = pool['heroes'].get(hero)
                # Scores from an older menu version cannot block promotion under
                # the current menu version.
                if old is None or old.get('menuVersion') != menu_version or wins > old['wins']:
                    pool['heroes'][hero] = self.descriptor(path, round=number, wins=wins, games=games, menuVersion=menu_version)
                    changed = True
            if changed:
                contents = dict(shared=pool['shared'], heroes=pool['heroes'])
                key = hashlib.sha256(json.dumps(contents,sort_keys=True).encode()).hexdigest()
                pool = dict(**contents, id=key)
                snapshots = self.directory/'snapshots'
                snapshots.mkdir(exist_ok=True)
                atomic_write(snapshots/(key+'.json'), pool)
                atomic_write(self.index, pool)
            return pool

    def weights(self, record, hero=None):
        import torch
        from model import EntityPolicy
        key = record['sha256']
        if key not in self.cache:
            path = self.root/record['path']
            if digest_file(path) != key:
                raise ValueError(f'Champion checkpoint changed: {path}')
            cp = torch.load(path, map_location='cpu', weights_only=False)
            phase = cp.get('v3_phase')
            owner = cp.get('v3_hero') if phase == 'specialist' else 'sage' if phase == 'sage' else None
            if owner != hero or phase not in ('shared','specialist','sage'):
                raise ValueError(f'Wrong champion for {hero}: {path}')
            if hero is not None and (cp['specialist']['hero'] != hero or cp['specialist']['round'] != record['round']):
                raise ValueError(f'Wrong evaluated round: {path}')
            network, vocabulary = EntityPolicy.restore(cp)
            if hero is None:
                # All untrained specialists start with the same frozen head. Share
                # that one inference instance instead of allocating 72 GPU copies.
                network.use_initial_hero_heads()
            self.cache[key] = network, vocabulary
        return self.cache[key]

    def pin(self, configs, focal):
        pool = json.loads(self.index.read_text())
        live = {r['sha256'] for r in [pool['shared'], *pool['heroes'].values()]}
        self.cache = {k:v for k,v in self.cache.items() if k in live}
        routes = {}
        def champion(hero):
            name = hero if hero in pool['heroes'] else 'shared'
            if name not in routes:
                routes[name] = (self.weights(pool['heroes'][hero], hero) if name != 'shared'
                                else self.weights(pool['shared']))
            return 'model:'+name

        for c in configs:
            seat = c['focusSeat']
            if (len(c['heroIds']) != 6 or c.get('focusForm', c['heroIds'][seat]) != focal
                    or c['heroIds'][seat] != START_FORM.get(focal, focal)):
                raise ValueError('Focal seat mismatch in champion lineup')
            policies = ['model' if i == seat else champion(hero) for i, hero in enumerate(c['heroIds'])]
            # A seat whose current hero differs from its trained form uses that
            # hero's champion; the worker routes by the current hero.
            transforms = {form: champion(form) for start in c['heroIds'] for form in SEAT_FORMS.get(start, ())}
            c.update(seatPolicies=policies, transformPolicies=transforms, allSeatsV3=True,
                     menuVersion=MENU_VERSION, opponent='champions:'+pool['id'])
        incumbent = pool['heroes'].get(focal)
        actor = self.weights(incumbent, focal) if incumbent else self.weights(pool['shared'])
        return pool, actor, routes


def bootstrap(directory):
    from rotation import EvaluationWindow
    pool = ChampionPool(directory)
    work = pool.root
    shared = pool.descriptor(work/'shared/round-000008.pt', round=8)
    records = {}
    archived = work/'archived-champions'
    for h,r in json.loads((archived/'index.json').read_text()).items():
        path = archived/r['file']
        if digest_file(path) != r['sha256']:
            raise ValueError(f'Archived checksum mismatch: {h}')
        records[h] = (path,r['round'],r['wins'],r['games'])
    for p in (work/'runs').iterdir():
        h = p.name
        folder = p/h/h
        window = EvaluationWindow(folder,h,288,0,menu_version=MENU_VERSION)
        if window.best and (h not in records or window.best['wins'] > records[h][2]):
            b = window.best
            records[h] = (folder/f"round-{b['round']:06d}.pt",b['round'],b['wins'],288)
    return pool.publish(shared,records)


if __name__ == '__main__':
    import sys
    result = bootstrap(sys.argv[1])
    print({hero:[v['round'],v['wins']] for hero,v in result['heroes'].items()})
