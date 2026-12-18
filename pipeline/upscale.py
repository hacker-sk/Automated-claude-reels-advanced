#!/usr/bin/env python3
"""Image upscaler for the Gemini paid API pictures (used by pipeline/gemini_grid.py right after a sheet is sliced).

Model: Real-ESRGAN "realesr-animevideov3" (open source, BSD-3, 2.5 MB, x4, made for line art and flat colour; it runs on the CPU of a
GitHub runner). The network is written out here (about 25 lines of PyTorch) so no basicsr / realesrgan package is needed; the weights
come from the official Real-ESRGAN release on GitHub and are cached in ~/.cache/stickman-upscale.

  upscale(img, target, tag='')  PIL image in -> PIL image out, whose long edge is `target` pixels (the picture is made x4 by the model, then
                         scaled to the target with Lanczos; a picture that is already as large is left alone).
  target_of(setting)     "1K" -> 1024, "2K" -> 2048, a number -> that number, "off" -> 0
  events()               one dict per picture (tag, method, sizes, seconds, error) for the run report
  info()                 how the model was loaded (weights cached or downloaded, torch version, CPU threads, tile size)

Any problem (no torch, no download, out of memory) is reported loudly and the picture is scaled with plain Lanczos instead, so a reel
is never lost because of the upscaler. Every picture gets its own log line that says which of the two happened, and why.
"""
import os
import sys
import threading
import time
import urllib.request

WEIGHTS_URL = 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-animevideov3.pth'
WEIGHTS = os.path.join(os.path.expanduser('~'), '.cache', 'stickman-upscale', 'realesr-animevideov3.pth')
TILE, PAD, SCALE = 256, 16, 4
_NET = {}
_WARNED = set()
_LOCK = threading.Lock()   # one picture at a time: the model uses all CPU threads, and sheets may be sliced in parallel
_EVENTS = []
_INFO = {}


def say(*a):
    print('[upscale] ' + ' '.join(str(x) for x in a) + '\n', end='', flush=True)


def warn(key, msg):
    if key not in _WARNED:
        _WARNED.add(key)
        print('::warning::UPSCALE: ' + msg + '\n', end='', flush=True)


def events():
    return list(_EVENTS)


def info():
    return dict(_INFO)


def target_of(setting):
    s = str(setting if setting is not None else '2K').strip().lower()
    if s in ('off', 'no', 'none', '0', 'false'):
        return 0
    if s in ('1k', '1024'):
        return 1024
    if s in ('2k', '2048'):
        return 2048
    if s == '4k':
        return 4096
    try:
        return max(256, min(4096, int(float(s))))
    except ValueError:
        raise ValueError('gemini_upscale "%s" must be off, 1K, 2K, 4K or a number of pixels' % setting)


def _build(torch):
    nn = torch.nn
    F = torch.nn.functional

    class SRVGGNetCompact(nn.Module):
        """realesr-animevideov3: 3 -> 64 feature convs (16 conv + PReLU), one conv to 3*16 channels, pixel shuffle x4, plus a nearest x4 copy."""

        def __init__(self, num_feat=64, num_conv=16, scale=4):
            super().__init__()
            self.scale = scale
            body = [nn.Conv2d(3, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
            for _ in range(num_conv):
                body += [nn.Conv2d(num_feat, num_feat, 3, 1, 1), nn.PReLU(num_parameters=num_feat)]
            body.append(nn.Conv2d(num_feat, 3 * scale * scale, 3, 1, 1))
            self.body = nn.ModuleList(body)

        def forward(self, x):
            out = x
            for layer in self.body:
                out = layer(out)
            out = F.pixel_shuffle(out, self.scale)
            return out + F.interpolate(x, scale_factor=self.scale, mode='nearest')

    return SRVGGNetCompact()


def _load():
    if 'net' in _NET:
        return _NET['torch'], _NET['net']
    t0 = time.time()
    import torch
    cached = os.path.isfile(WEIGHTS) and os.path.getsize(WEIGHTS) > 1_000_000
    if not cached:
        os.makedirs(os.path.dirname(WEIGHTS), exist_ok=True)
        tmp = WEIGHTS + '.part'
        urllib.request.urlretrieve(WEIGHTS_URL, tmp)
        if os.path.getsize(tmp) < 1_000_000:
            raise RuntimeError('the model download is too small (%d bytes)' % os.path.getsize(tmp))
        os.replace(tmp, WEIGHTS)
    net = _build(torch)
    state = torch.load(WEIGHTS, map_location='cpu', weights_only=True)
    net.load_state_dict(state.get('params', state), strict=True)
    net.eval()
    threads = max(1, os.cpu_count() or 1)
    torch.set_num_threads(threads)
    _NET.update(torch=torch, net=net)
    _INFO.update(model='realesr-animevideov3 (Real-ESRGAN, x4, open source, runs on the runner CPU, no API and no cost)',
                 weights='found in the runner cache' if cached else 'downloaded now from the Real-ESRGAN release on GitHub',
                 weights_kb=round(os.path.getsize(WEIGHTS) / 1024), torch=getattr(torch, '__version__', '?'), cpu_threads=threads,
                 tile=TILE, overlap=PAD, load_seconds=round(time.time() - t0, 1))
    say('model ready: %s; weights %s (%d KB); torch %s; %d CPU threads; tiles of %d px with %d px overlap; loaded in %.1f s' %
        (_INFO['model'], _INFO['weights'], _INFO['weights_kb'], _INFO['torch'], threads, TILE, PAD, _INFO['load_seconds']))
    return torch, net


def _run(img):
    import numpy as np
    from PIL import Image
    torch, net = _load()
    a = np.asarray(img.convert('RGB'), dtype=np.float32) / 255.0
    t = torch.from_numpy(a).permute(2, 0, 1).unsqueeze(0)
    with torch.no_grad():
        # tiles of 256 px with a 16 px overlap keep the memory flat on a small runner
        _, _, h, w = t.shape
        tile, pad, s = TILE, PAD, SCALE
        out = torch.zeros(1, 3, h * s, w * s)
        for y in range(0, h, tile):
            for x in range(0, w, tile):
                y0, x0 = max(0, y - pad), max(0, x - pad)
                y1, x1 = min(h, y + tile + pad), min(w, x + tile + pad)
                o = net(t[:, :, y0:y1, x0:x1])
                oy, ox = (y - y0) * s, (x - x0) * s
                ph, pw = min(tile, h - y) * s, min(tile, w - x) * s
                out[:, :, y * s:y * s + ph, x * s:x * s + pw] = o[:, :, oy:oy + ph, ox:ox + pw]
    arr = (out.clamp(0, 1)[0].permute(1, 2, 0).numpy() * 255.0 + 0.5).astype('uint8')
    return Image.fromarray(arr, 'RGB')


def upscale(img, target, tag=''):
    """Returns img with its long edge = target (0 = leave alone). Never raises. `tag` names the picture in the log and the report."""
    from PIL import Image
    img = img.convert('RGB')
    label = ('%s: ' % tag) if tag else ''
    ev = {'tag': tag, 'in': [img.width, img.height], 'target': target}
    if not target:
        ev.update(method='off', out=[img.width, img.height], seconds=0.0, error='')
        _EVENTS.append(ev)
        say('%supscaling is off, picture kept at %dx%d' % (label, img.width, img.height))
        return img
    long_edge = max(img.size)
    if long_edge >= target:
        ev.update(method='not needed', out=[img.width, img.height], seconds=0.0, error='')
        _EVENTS.append(ev)
        say('%s%dx%d is already as large as the target %d px, left alone' % (label, img.width, img.height, target))
        return img
    scale = target / float(long_edge)
    size = (round(img.width * scale), round(img.height * scale))
    t0 = time.time()
    try:
        with _LOCK:
            big = _run(img)
        if max(big.size) != target:
            big = big.resize(size, Image.LANCZOS)
        sec = time.time() - t0
        ev.update(method='Real-ESRGAN', out=[big.width, big.height], seconds=round(sec, 1), error='')
        _EVENTS.append(ev)
        say('%s%dx%d -> %dx%d with Real-ESRGAN x4 then Lanczos to the target (%.1f s)' % (label, img.width, img.height, big.width, big.height, sec))
        return big
    except Exception as e:  # noqa
        sec = time.time() - t0
        err = '%s: %s' % (type(e).__name__, str(e)[:200])
        out = img.resize(size, Image.LANCZOS)
        ev.update(method='Lanczos (Real-ESRGAN FAILED)', out=[out.width, out.height], seconds=round(sec, 1), error=err)
        _EVENTS.append(ev)
        say('%sERROR, Real-ESRGAN did not run (%s). %dx%d -> %dx%d with plain Lanczos instead (softer picture, video still made)' %
            (label, err, img.width, img.height, out.width, out.height))
        warn('fail', 'the Real-ESRGAN upscaler could not run (%s); pictures are enlarged with plain Lanczos instead (softer)' % err)
        return out


if __name__ == '__main__':
    from PIL import Image
    if len(sys.argv) < 4:
        print('usage: upscale.py in.png out.png 1K|2K|<pixels>')
        sys.exit(2)
    upscale(Image.open(sys.argv[1]), target_of(sys.argv[3])).save(sys.argv[2])
