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
def download(asset, save_dir, progress=None):
    """下载安装包到 save_dir，返回 (本地路径, 字节数)。"""
    urls = [u for u in [asset.get('url'), asset.get('api_url')] if u]
    if not urls:
        raise RuntimeError('该版本没有附带安装包')
    name = asset.get('name') or '班主任工作台_安装包.exe'
    if not name.lower().endswith('.exe'):
        name += '.exe'
    os.makedirs(save_dir, exist_ok=True)
    dst = os.path.join(save_dir, name)
    tmp = dst + '.part'

    err = None
    for url in urls:
        try:
            req = urllib.request.Request(url, headers=_headers(
                {'Accept': 'application/octet-stream'}))
            with _open(req, timeout=60) as r:
                total = int(r.headers.get('Content-Length') or 0)
                done = 0
                with open(tmp, 'wb') as f:
                    while True:
                        chunk = r.read(256 * 1024)
                        if not chunk:
                            break
                        f.write(chunk)
                        done += len(chunk)
                        if progress and total:
                            progress(done, total)
                if total and done != total:
                    raise RuntimeError('下载不完整（%d/%d）' % (done, total))
            err = None
            break
        except Exception as e:
            err = e
            continue
    if err is not None:
        try:
            os.path.exists(tmp) and os.remove(tmp)
        except Exception:
            pass
        raise RuntimeError('下载安装包失败：%s' % err)

    if os.path.exists(dst):
        os.remove(dst)
    os.replace(tmp, dst)
    return dst, os.path.getsize(dst)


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
    subprocess.Popen(['cmd', '/c', 'start', '', bat], shell=False,
                     creationflags=0x08000000)
