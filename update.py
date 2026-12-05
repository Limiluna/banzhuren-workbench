# -*- coding: utf-8 -*-
"""
update.py —— 班主任工作台 · 检查更新 / 下载安装包 / 自动安装

设计要点
- 更新源：GitHub 仓库 Limiluna/banzhuren-workbench 的 Releases
- 不碰数据：新版用「安装包」覆盖程序，安装包只替换 exe 与快捷方式，
  「工作台数据」目录永远保留
- 只用标准库 + 同目录 github_net.py（DoH 选路，解决国内直连 api.github.com 不通）

对外接口
    check(repo, local_version)      -> dict   检查是否有新版本
    download(asset, save_dir)       -> (path, size) 下载安装包
    apply_install(installer, dir)   -> None   退出本程序 → 静默安装 → 重新启动
"""

import json
import os
import ssl
import subprocess
import urllib.error
import urllib.request

REPO = 'Limiluna/banzhuren-workbench'
USER_AGENT = 'banzhuren-workbench-updater'
# 公共仓库读 Release 不需要令牌；私有才需要。留空即可。
TOKEN = ''

_SSL = ssl._create_unverified_context()   # 兼容证书库不全的机器


# ---------------------------------------------------------------- 版本比较
def vkey(s):
    """'1.2.10' -> (1, 2, 10)，非数字段忽略。"""
    out = []
    for part in str(s or '').lstrip('vV').split('.'):
        num = ''
        for ch in part:
            if ch.isdigit():
                num += ch
            else:
                break
        out.append(int(num) if num else 0)
    while len(out) < 3:
        out.append(0)
    return tuple(out[:4])


def is_newer(remote, local):
    return vkey(remote) > vkey(local)


# ---------------------------------------------------------------- HTTP
def _headers(extra=None):
    h = {'Accept': 'application/vnd.github+json',
         'User-Agent': USER_AGENT,
         'X-GitHub-Api-Version': '2022-11-28'}
    if TOKEN:
        h['Authorization'] = 'Bearer ' + TOKEN
    if extra:
        h.update(extra)
    return h


def _open(req, timeout=20):
    """带 DoH 选路重试的打开：先直连，失败再逐个换 IP。"""
    errors = []
    try:
        return urllib.request.urlopen(req, timeout=timeout, context=_SSL)
    except urllib.error.HTTPError:
        raise                      # 4xx/5xx 是服务端的有效应答，不换 IP 重试
    except Exception as e:
        errors.append('直连失败：%s' % e)
    try:
        import github_net
    except Exception:
        raise RuntimeError('；'.join(errors))
    host = 'api.github.com'
    for ip in github_net.get_api_ips()[:4]:
        try:
            with github_net.override_dns(host, ip):
                return urllib.request.urlopen(req, timeout=timeout, context=_SSL)
        except urllib.error.HTTPError as e:
            raise                  # 300 以外的状态码直接交给上层判断
        except Exception as e:
            errors.append('%s：%s' % (ip, e))
    raise RuntimeError('；'.join(errors[-3:]))


def _get_json(url, timeout=20):
    req = urllib.request.Request(url, headers=_headers())
    with _open(req, timeout) as r:
        return json.loads(r.read().decode('utf-8'))


# ---------------------------------------------------------------- 检查更新
def check(repo=REPO, local_version='0.0.0'):
    """返回 {ok, hasUpdate, localVersion, remoteVersion, notes, asset, publishedAt}"""
    url = 'https://api.github.com/repos/%s/releases/latest' % repo
    try:
        rel = _get_json(url)
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return {'ok': True, 'hasUpdate': False,
                    'localVersion': local_version,
                    'message': '云端还没有发布版本'}
        return {'ok': False, 'error': '检查更新失败（HTTP %d）' % e.code}
    except Exception as e:
        return {'ok': False, 'error': '检查更新失败：%s' % e}

    remote = str(rel.get('tag_name') or '').lstrip('vV')
    assets = rel.get('assets') or []
    exe = None
    for a in assets:
        name = str(a.get('name', '')).lower()
        if name.endswith('.exe'):
            exe = {'name': a.get('name'), 'url': a.get('browser_download_url'),
                   'api_url': a.get('url'), 'size': a.get('size', 0)}
            break

    # 安装包版本：优先用 Release 附件名里带版本号的 exe
    return {
        'ok': True,
        'hasUpdate': is_newer(remote, local_version),
        'localVersion': local_version,
        'remoteVersion': remote,
        'notes': (rel.get('body') or '').strip(),
        'publishedAt': rel.get('published_at') or '',
        'asset': exe,
        'page': rel.get('html_url') or '',
    }


# ---------------------------------------------------------------- 下载
# 国内直连 github.com 的 Release 附件常被限速到 20-40 KB/s（实测 34MB 要 15 分钟），
# 所以先走加速镜像，再回退官方地址。镜像只是转发同一个 URL，文件内容一致。
MIRRORS = [
    'https://ghfast.top/',          # 实测 ~1.3 MB/s
    'https://gh-proxy.com/',        # 实测 ~110 KB/s，备用
]


def _candidate_urls(asset):
    """返回 (显示名, 下载地址列表)，镜像在前、官方在后。"""
    official = asset.get('url') or ''
    api_url = asset.get('api_url') or ''
    urls = []
    if official.startswith('https://github.com/'):
        for m in MIRRORS:
            urls.append(m + official)
    if official:
        urls.append(official)
    if api_url:
        urls.append(api_url)     # api_url 需要令牌，放最后兜底
    return urls


def download(asset, save_dir, progress=None, chunk=256 * 1024):
    """下载安装包到 save_dir，返回 (本地路径, 字节数)。

    - 先试镜像，再试官方地址
    - 每个地址最多重试 3 次，支持 Range 断点续传
    - 全部失败才报错
    """
    urls = _candidate_urls(asset)
    if not urls:
        raise RuntimeError('该版本没有附带安装包')
    name = asset.get('name') or '班主任工作台_安装包.exe'
    if not name.lower().endswith('.exe'):
        name += '.exe'
    os.makedirs(save_dir, exist_ok=True)
    dst = os.path.join(save_dir, name)
    tmp = dst + '.part'
    expect = int(asset.get('size') or 0)

    def _once(url):
        have = os.path.getsize(tmp) if os.path.exists(tmp) else 0
        hdr = {'Accept': 'application/octet-stream'}
        if have and expect and have < expect:
            hdr['Range'] = 'bytes=%d-' % have
        elif have:
            try:
                os.remove(tmp)
            except Exception:
                pass
            have = 0
        req = urllib.request.Request(url, headers=_headers(hdr))
        with _open(req, timeout=45) as r:
            if have and r.status != 206:
                have = 0      # 服务端不支持续传，从头来
            mode = 'ab' if have else 'wb'
            done = have
            with open(tmp, mode) as f:
                while True:
                    data = r.read(chunk)
                    if not data:
                        break
                    f.write(data)
                    done += len(data)
                    if progress and expect:
                        progress(done, expect)
        size = os.path.getsize(tmp)
        if expect and size != expect:
            raise RuntimeError('大小不符（%d/%d）' % (size, expect))
        return size

    errors = []
    for url in urls:
        for attempt in range(3):
            try:
                size = _once(url)
                if os.path.exists(dst):
                    os.remove(dst)
                os.replace(tmp, dst)
                return dst, size
            except urllib.error.HTTPError as e:
                errors.append('%s → HTTP %d' % (url.split('/')[2], e.code))
                if e.code in (401, 403, 404):
                    break          # 该地址不可用，换下一个
                import time as _t
                _t.sleep(1)
            except Exception as e:
                errors.append('%s → %s' % (url.split('/')[2], e))
                import time as _t
                _t.sleep(1)
    try:
        os.path.exists(tmp) and os.remove(tmp)
    except Exception:
        pass
    raise RuntimeError('下载安装包失败，请检查网络后重试。\n' + '\n'.join(errors[-4:]))


# ---------------------------------------------------------------- 安装
def apply_install(installer_path, target_dir, exe_name='班主任工作台.exe',
                  relaunch=True):
    """写一个延迟批处理：等本程序退出 → 静默安装到 target_dir → 启动新版。

    安装包（installer.py）只替换 exe / 快捷方式 / 注册表项，
    「工作台数据」目录不会被删除，所以老师的数据是安全的。
    """
    if not os.path.exists(installer_path):
        raise RuntimeError('找不到下载好的安装包：%s' % installer_path)

    work = os.path.join(target_dir, '工作台数据')
    os.makedirs(work, exist_ok=True)
    bat = os.path.join(work, '应用更新.bat')

    lines = [
        '@echo off',
        'chcp 65001 >nul',
        'setlocal',
        'title 班主任工作台 · 正在更新',
        'rem 等旧程序退出（最多 30 秒）',
        'set /a n=0',
        ':wait',
        'tasklist /FI "IMAGENAME eq %s" 2>nul | find /I "%s" >nul' % (exe_name, exe_name),
        'if errorlevel 1 goto killdone',
        'set /a n+=1',
        'if %n% GEQ 30 goto killdone',
        'timeout /t 1 >nul',
        'goto wait',
        ':killdone',
        'rem 旧进程若仍在，强制结束',
        'taskkill /F /IM "%s" >nul 2>&1' % exe_name,
        'timeout /t 1 >nul',
        'rem 静默安装（覆盖 exe 与快捷方式，不动工作台数据）',
        'start "" /wait "%s" --silent "%s"' % (installer_path, target_dir),
    ]
    if relaunch:
        lines.append('start "" "%s"' % os.path.join(target_dir, exe_name))
    lines += ['exit /b 0']
    with open(bat, 'w', encoding='utf-8') as f:
        f.write('\r\n'.join(lines) + '\r\n')

    with open(os.path.join(work, '更新日志.txt'), 'a', encoding='utf-8') as f:
        f.write('准备安装：%s -> %s\n' % (installer_path, target_dir))
    # 不再用 cmd /c start（它会另开一个黑色控制台窗口），
    # 直接跑 bat 并加 CREATE_NO_WINDOW | DETACHED_PROCESS：
    # 无窗口、且与本进程脱钩，主程序退出后批处理仍能继续装完。
    subprocess.Popen(['cmd', '/c', bat], shell=False,
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL,
                     creationflags=0x08000000 | 0x00000008)
