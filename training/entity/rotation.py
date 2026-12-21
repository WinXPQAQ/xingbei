"""Round-based development evaluations and durable FIFO specialist rotation."""
import hashlib
import json
import os
from pathlib import Path

INTERVAL = 10
PATIENCE = 50


def atomic_json(path, obj):
    temp = path.with_suffix('.tmp')
    with temp.open('w') as f:
        json.dump(obj, f, indent=2)
        f.flush()
        os.fsync(f.fileno())
    temp.replace(path)


def retirement(folder, entry):
    return folder / 'retirements' / f'from-{entry:06d}' / 'result.json'


class EvaluationWindow:
    def __init__(self, folder, hero, games, entry, menu_version=None):
        self.folder = folder
        self.hero = hero
        self.games = games
        self.entry = entry
        self.menu_version = menu_version
        self.last = 0
        self.best = None
        self.valid = False
        for path in sorted(folder.glob(f'evaluation-*-{games}.json')):
            self.observe(json.loads(path.read_text()))

    def observe(self, result):
        if self.menu_version is not None and result.get('menuVersion') != self.menu_version:
            return
        assert result['hero'] == self.hero and result['round'] >= self.last
        self.last = result['round']
        self.valid = (all(result[key]['completed'] == self.games for key in ('control', 'specialist'))
                      and result['paired']['paired_completed'] == self.games)
        if self.valid and (self.best is None or result['specialist']['wins'] > self.best['wins']):
            self.best = dict(round=self.last, wins=result['specialist']['wins'])

    @property
    def deadline(self):
        return max(self.entry, self.best['round'] if self.best else 0) + PATIENCE

    def due(self, completed):
        if not self.last:
            return completed >= 1
        return completed > self.last and (completed >= self.last + INTERVAL or completed >= self.deadline)

    def finish_if_stalled(self, completed):
        if not self.valid or self.last != completed or completed < self.deadline:
            return False
        marker = retirement(self.folder, self.entry)
        marker.parent.mkdir(parents=True, exist_ok=True)
        best = self.best['round']
        checkpoint = self.folder / f'round-{best:06d}.pt'
        for source, name in ((checkpoint, 'best.pt'), (Path(str(checkpoint)+'.json'), 'best.pt.json'),
                             (self.folder / f'evaluation-{best:06d}-{self.games}.json', 'best-evaluation.json')):
            dest = marker.parent / name
            if not dest.exists():
                os.link(source, dest)
            elif not dest.samefile(source) and dest.read_bytes() != source.read_bytes():
                raise ValueError(f'Conflicting retirement archive: {dest}')
        with checkpoint.open('rb') as f:
            digest = hashlib.sha256(f.read()).hexdigest()
        atomic_json(marker, dict(hero=self.hero, entry_round=self.entry, retired_round=completed,
                                 best_round=best, wins=self.best['wins'], games=self.games, sha256=digest))
        return True


class RotationQueue:
    def __init__(self, directory, initial, eligible, excluded):
        self.directory = directory
        self.path = directory / 'rotation-state.json'
        if self.path.exists():
            self.state = json.loads(self.path.read_text())
        else:
            self.state = dict(active=dict.fromkeys(initial, 0),
                              waiting=[h for h in eligible if h not in (*initial, *excluded)])
            atomic_json(self.path, self.state)
        # Heroes added to the eligible list after the queue was saved join the
        # back of the waiting list.
        known = set(self.state['active']) | set(self.state['waiting'])
        added = [h for h in eligible if h not in known and h not in excluded]
        if added:
            self.state['waiting'].extend(added)
            atomic_json(self.path, self.state)
        roster = list(self.state['active']) + self.state['waiting']
        if (len(self.state['active']) != len(initial) or len(roster) != len(set(roster))
                or set(roster) != set(eligible)-set(excluded)):
            raise ValueError('Invalid saved specialist rotation roster')

    def replace_if_retired(self, hero):
        active, waiting = self.state['active'], self.state['waiting']
        entry = active[hero]
        phase = self.directory/'runs'/hero/hero
        marker = retirement(phase/hero, entry)
        if not marker.is_file():
            return None
        result = json.loads(marker.read_text())
        if result['hero'] != hero or result['entry_round'] != entry:
            raise ValueError(f'Wrong rotation marker: {marker}')
        for candidate in waiting:
            target = self.directory/'runs'/candidate/candidate
            if not (target/'PAUSE').exists():
                break
        else:
            return None
        checkpoints = sorted((target/candidate).glob('round-*.pt.json'))
        next_entry = int(checkpoints[-1].name[6:-8]) if checkpoints else 0
        del active[hero]
        active[candidate] = next_entry
        waiting.remove(candidate)
        waiting.append(hero)
        atomic_json(self.path, self.state)
        return candidate
