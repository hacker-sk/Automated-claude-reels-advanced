#!/usr/bin/env python3
"""CPU upscaler for the Gemini grid panels: Real-ESRGAN "compact" (realesr-general-x4v3), 4x, no basicsr / realesrgan packages needed.
The small SRVGGNetCompact network is written out here and loads the official weights file (about 5 MB, downloaded once per run).
upscale_to_width(img, width) never raises: on any problem (no torch, no network, no memory) it returns a plain Lanczos resize and warns."""
import os, subprocess, sys, urllib.request

URL = 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth'
CACHE = os.path.join(os.path.expanduser('~'), '.cache', 'shorts_upscale', 'realesr-general-x4v3.pth')
_NET = None


def _need_torch():
    try:
        import torch, numpy  # noqa
        return
    except ImportError:
        pass
    print('Upscaler: installing CPU torch (once per run)', flush=True)
    for extra in ([], ['--break-system-packages']):
        if subprocess.call([sys.executable, '-m', 'pip', 'install', '-q', 'numpy', 'torch==2.8.0', '--index-url',
                            'https://download.pytorch.org/whl/cpu', '--extra-index-url', 'https://pypi.org/simple'] + extra) == 0:
            return
    raise RuntimeError('could not install torch')


def _build(torch, nf=64, nc=32, up=4):
    nn = torch.nn

    class SRVGGNetCompact(nn.Module):
        def __init__(self):
            super().__init__()
            self.up = up
            self.body = nn.ModuleList()
            self.body.append(nn.Conv2d(3, nf, 3, 1, 1))
            self.body.append(nn.PReLU(num_parameters=nf))
            for _ in range(nc):
                self.body.append(nn.Conv2d(nf, nf, 3, 1, 1))
                self.body.append(nn.PReLU(num_parameters=nf))
            self.body.append(nn.Conv2d(nf, 3 * up * up, 3, 1, 1))
            self.upsampler = nn.PixelShuffle(up)

        def forward(self, x):
            out = x
            for m in self.body:
                out = m(out)
            out = self.upsampler(out)
            return out + torch.nn.functional.interpolate(x, scale_factor=self.up, mode='nearest')
    return SRVGGNetCompact()


def _net():
    global _NET
    if _NET is None:
        _need_torch()
        import torch
        if not os.path.isfile(CACHE) or os.path.getsize(CACHE) < 1000000:
            os.makedirs(os.path.dirname(CACHE), exist_ok=True)
            urllib.request.urlretrieve(URL, CACHE)
        net = _build(torch)
        sd = torch.load(CACHE, map_location='cpu', weights_only=True)
        net.load_state_dict(sd.get('params', sd), strict=True)
        net.eval()
        torch.set_num_threads(max(1, os.cpu_count() or 1))
        _NET = net
    return _NET


def _run(net, img):
    import numpy as np
    import torch
    from PIL import Image
    x = torch.from_numpy(np.asarray(img.convert('RGB'), dtype=np.float32) / 255.0).permute(2, 0, 1).unsqueeze(0)
    _, _, h, w = x.shape
    with torch.inference_mode():
        if h * w <= 400000:
            y = net(x)
        else:
            T, P = 256, 16
            y = torch.zeros(1, 3, h * 4, w * 4)
            for ty in range(0, h, T):
                for tx in range(0, w, T):
                    y0, y1 = max(ty - P, 0), min(ty + T + P, h)
                    x0, x1 = max(tx - P, 0), min(tx + T + P, w)
                    o = net(x[:, :, y0:y1, x0:x1])
                    cy, cx = (ty - y0) * 4, (tx - x0) * 4
                    ch, cw = (min(ty + T, h) - ty) * 4, (min(tx + T, w) - tx) * 4
                    y[:, :, ty * 4:ty * 4 + ch, tx * 4:tx * 4 + cw] = o[:, :, cy:cy + ch, cx:cx + cw]
    arr = (y.clamp(0, 1)[0].permute(1, 2, 0).numpy() * 255.0 + 0.5).astype('uint8')
    return Image.fromarray(arr)


def upscale_to_width(img, width):
    from PIL import Image
    w, h = img.size
    if w >= width:
        return img
    size = (width, round(h * width / float(w)))
    try:
        return _run(_net(), img).resize(size, Image.LANCZOS)
    except Exception as e:
        print('::warning::UPSCALER: %s, using a plain Lanczos resize for this picture' % str(e)[:200], flush=True)
        return img.resize(size, Image.LANCZOS)
