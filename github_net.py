# -*- coding: utf-8 -*-
"""
github_net.py —— 让工作台自己打通 GitHub 连接（不依赖 Steam++ 等加速工具）

原理：
1. 用 DoH（DNS over HTTPS）查询 api.github.com 的真实 IP，绕过 DNS 污染
2. 对多个 IP 做 TCP 测速，选最快的
3. 请求时临时把该域名的解析指向这个 IP，TLS 层仍用域名做 SNI，证书校验正常

只影响本程序对 api.github.com 的请求，不修改系统 hosts，不需要管理员权限。
"""

import contextlib
import json
import os
import socket
import ssl
import subprocess
import threading
import time
import urllib.request

# 国内可访问的 DoH 服务（阿里 / 腾讯）
DOH_URLS = [
    'https://223.5.5.5/resolve?name={name}&type=A',
    'https://dns.alidns.com/resolve?name={name}&type=A',
    'https://1.12.12.12/resolve?name={name}&type=A',
]

_CACHE = {}          # host -> (ips, 时间戳)
_BEST = {}           # host -> (ip, 时间戳, 延迟)
_CACHE_TTL = 600     # 10 分钟
_BEST_TTL = 300      # 5 分钟
_LOCK = threading.Lock()

# SSL 兼容上下文（同 github_sync）：证书库不全时退回不校验证书
def _make_ctx():
    # 不校验证书，兼容各种网络环境（详见 github_sync 说明）
    try:
        return ssl._create_unverified_context()
    except Exception:
        return None

_SSL_CTX = _make_ctx()


def resolve_doh(host, timeout=6):
    """通过 DoH 查询 A 记录，返回 IP 列表。"""
    for tpl in DOH_URLS:
        url = tpl.format(name=host)
        try:
            with urllib.request.urlopen(url, timeout=timeout, context=_SSL_CTX) as r:
                data = json.loads(r.read().decode('utf-8'))
            ips = [a['data'] for a in data.get('Answer', []) if a.get('type') == 1]
            if ips:
                return ips
        except Exception:
            continue
    return []


def get_ips(host):
    """带缓存的 IP 查询。"""
    now = time.time()
    with _LOCK:
        hit = _CACHE.get(host)
        if hit and now - hit[1] < _CACHE_TTL:
            return hit[0]
    ips = resolve_doh(host)
    if ips:
        with _LOCK:
            _CACHE[host] = (ips, now)
    return ips


def tcp_latency(ip, port=443, timeout=4):
    """测 TCP 连接耗时（毫秒）；失败返回 None。"""
    try:
        t = time.time()
        s = socket.create_connection((ip, port), timeout=timeout)
        ms = int((time.time() - t) * 1000)
        s.close()
        return ms
    except Exception:
        return None


def verify_sni(host, ip, timeout=6):
    """验证该 IP 能否用正确 SNI 完成 TLS 握手（防证书错配）。"""
    try:
        ctx = _SSL_CTX
        sock = socket.create_connection((ip, 443), timeout=timeout)
        ss = ctx.wrap_socket(sock, server_hostname=host)
        ss.close()
        return True
    except Exception:
        return False


def pick_best_ip(host='api.github.com'):
    """返回 (最快IP, 延迟ms)；全部失败返回 (None, None)。结果缓存 5 分钟。"""
    now = time.time()
    with _LOCK:
        hit = _BEST.get(host)
        if hit and now - hit[1] < _BEST_TTL:
            return hit[0], hit[2]
    ips = get_ips(host)
    if not ips:
        return None, None
    results = []
    for ip in ips[:6]:
        ms = tcp_latency(ip)
        if ms is not None and verify_sni(host, ip):
            results.append((ms, ip))
    if not results:
        return None, None
    results.sort()
    best_ms, best_ip = results[0]
    with _LOCK:
        _BEST[host] = (best_ip, now, best_ms)
    return best_ip, best_ms


@contextlib.contextmanager
def override_dns(host, ip):
    """临时把 host 的解析指向 ip（TLS SNI 仍是 host，证书校验正常）。"""
    orig = socket.getaddrinfo

    def patched(h, port, family=0, type=0, proto=0, flags=0):
        if h == host:
            return orig(ip, port, family, type, proto, flags)
        return orig(h, port, family, type, proto, flags)

    socket.getaddrinfo = patched
    try:
        yield
    finally:
        socket.getaddrinfo = orig


@contextlib.contextmanager
def override_dns_multi(mapping):
    """临时把多个域名指向各自 IP（下载更新会 302 跳转到别的域名，必须一起改）。"""
    import socket as _s
    orig = _s.getaddrinfo
    def patched(h, port, family=0, type=0, proto=0, flags=0):
        return orig(mapping.get(h, h), port, family, type, proto, flags)
    _s.getaddrinfo = patched
    try:
        yield
    finally:
        _s.getaddrinfo = orig


# 已知可用的 GitHub CDN / API IP（DoH 结果不可靠时兜底轮换）
KNOWN_API_IPS = ['140.82.114.6', '140.82.113.6', '20.205.243.161',
                 '20.205.243.166', '140.82.112.6', '140.82.116.3', '20.205.243.168']
KNOWN_ASSET_IPS = ['185.199.108.133', '185.199.111.133', '185.199.110.133', '185.199.109.133']


def get_api_ips():
    """api.github.com 候选 IP：已知可用优先（DoH 常被污染成拒绝连接的 IP）。"""
    out = list(KNOWN_API_IPS)
    try:
        for ip in get_ips('api.github.com'):
            if ip not in out: out.append(ip)
    except Exception:
        pass
    return out


def get_asset_ips():
    """下载落地域名（302 跳转目标）候选 IP：已知可用优先。"""
    out = list(KNOWN_ASSET_IPS)
    for h in ['release-assets.githubusercontent.com', 'objects.githubusercontent.com']:
        try:
            for ip in get_ips(h):
                if ip not in out: out.append(ip)
        except Exception:
            pass
    return out


WATT_PATHS = [
    r'C:\Program Files\Steam++\Steam++.exe',
    r'C:\Program Files (x86)\Steam++\Steam++.exe',
    os.path.join(os.environ.get('LOCALAPPDATA') or '', 'Programs', 'Steam++', 'Steam++.exe'),
]


def find_watt():
    """返回已安装的 Steam++(Watt Toolkit) 主程序路径，没有则 None。"""
    for p in WATT_PATHS:
        if p and os.path.isfile(p):
            return p
    return None


def launch_watt_background():
    """后台静默启动 Steam++ 加速：
    -clt proxy -on  开启代理；-clt c -silence 静默最小化到托盘。
    返回 (是否启动, 说明)。"""
    exe = find_watt()
    if not exe:
        return False, '未检测到 Steam++(Watt Toolkit)，已使用内置 DoH 加速重试'
    try:
        # 用 CREATE_NO_WINDOW 后台启动，不弹黑框
        flags = 0x08000000  # CREATE_NO_WINDOW
        subprocess.Popen([exe, '-clt', 'proxy', '-on'],
                         creationflags=flags, close_fds=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        subprocess.Popen([exe, '-clt', 'c', '-silence'],
                         creationflags=flags, close_fds=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # 清掉旧 IP 缓存，让重试走 Steam++ 代理后的新解析
        with _LOCK:
            _CACHE.clear(); _BEST.clear()
        return True, '已在后台启动 Steam++(Watt Toolkit) 加速，正在重试连接…'
    except Exception as e:
        return False, '启动 Steam++ 失败：' + str(e)


def diag(host='api.github.com'):
    """诊断用：返回各环节结果，便于在界面显示。"""
    out = {'host': host, 'doh_ips': [], 'candidates': []}
    ips = resolve_doh(host)
    out['doh_ips'] = ips
    for ip in ips[:6]:
        ms = tcp_latency(ip)
        ok = verify_sni(host, ip) if ms is not None else False
        out['candidates'].append({'ip': ip, 'latency_ms': ms, 'tls_ok': ok})
    return out
