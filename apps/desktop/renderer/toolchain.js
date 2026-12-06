/**
 * 工具链市场窗口的渲染逻辑。
 *
 * 页面只渲染主进程给的视图、把用户操作交回主进程；文案与派生状态（是否随包、
 * 是否已装、有无更新）全部由主进程决定，页面不自己拼字符串，也不猜测状态。
 */

/** 当前视图。 */
let view
/** 当前分类页签，空串表示「全部」。 */
let category = ''
/** 搜索关键词，小写。 */
let query = ''
/** 正在安装的工具 id，空串表示空闲。 */
let installing = ''
/** 进度报告，按工具 id 索引。 */
const progress = new Map()
/** 每张卡片的错误提示，按工具 id 索引；重新拉取视图或再次操作该卡片时清除。 */
const errors = new Map()
/** 刷新索引是否正在进行，用于禁用按钮并显示「正在刷新…」。 */
let refreshPending = false
/** 内置清单面板是否展开；纯界面状态，主进程不需要知道。 */
let bundledOpen = false
/** 版本下拉里代表「随包副本」的取值；用不可能撞上真实版本号的字符串。 */
const BUNDLED_OPTION = '\u0000bundled'
/** 用户在卡片上选过、尚未安装的版本，按工具 id 索引；重绘后要回填，否则会装成别的线。 */
const chosenVersions = new Map()
/** 主进程在用户取消安装后给出的说明；它不是失败，卡片不该留下错误。 */
const CANCELLED = 'install cancelled'
/** 主进程拒绝第二个并发安装时的说明；换成一句用户看得懂的话。 */
const BUSY = 'an install is running'
/** 界面自己产生的提示（例如刷新失败）；下一次视图更新时清空。 */
let localNotice = ''
/** 等待二次确认的卸载，工具 id；空串表示没有。 */
let pendingUninstall = ''
/** 把「确认卸载」自动还原的定时器。 */
let pendingUninstallTimer = 0
/** 「确认卸载」停留的时长：够看清一次，又不至于让卡片一直悬在一个待执行的动作上。 */
const UNINSTALL_CONFIRM_MS = 3000

const el = id => document.getElementById(id)

/** 创建元素并设置属性和子节点。 */
function h(tag, props, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else node.setAttribute(key, value === true ? '' : String(value))
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue
    node.append(typeof child === 'string' ? document.createTextNode(child) : child)
  }
  return node
}

/** 按当前分类与关键词过滤工具。 */
function visibleTools() {
  const terms = query.trim().toLowerCase()
  return view.tools.filter(tool => {
    if (category !== '' && tool.categoryId !== category) return false
    if (terms === '') return true
    // 命令也算：装 Maven 的意义就是拿到 mvn，搜命令名必须能命中，否则用户只能先记住
    // 工具叫什么。
    return tool.name.toLowerCase().includes(terms)
      || tool.description.toLowerCase().includes(terms)
      || tool.commands.some(command => command.toLowerCase().includes(terms))
  })
}

/** 渲染分类页签；工具数量随过滤变化，页签上显示的是该分类的总数。 */
function renderCategories() {
  const nav = el('categories')
  nav.setAttribute('aria-label', view.categoriesLabel)
  nav.replaceChildren(
    h('button', {
      class: 'tab',
      type: 'button',
      // 这些按钮是过滤条件而不是页签：没有对应的 tabpanel，用 aria-pressed 表达
      // 「当前是否生效」，读屏才不会被一个没有面板的 tab 结构误导。
      'aria-pressed': category === '' ? 'true' : 'false',
      onclick: () => { category = ''; render() },
    }, view.allCategoriesLabel, h('span', { class: 'tab-count', text: String(view.tools.length) })),
    ...view.categories.map(entry => h('button', {
      class: 'tab',
      type: 'button',
      'aria-pressed': category === entry.id ? 'true' : 'false',
      onclick: () => { category = entry.id; render() },
    }, entry.label, h('span', { class: 'tab-count', text: String(entry.count) }))),
  )
}

/** 选中版本：多线工具优先当前激活线，否则首选第一条线的最新版。 */
function selectedVersion(tool) {
  for (const line of tool.lines) {
    if (line.versions.some(entry => entry.active)) {
      return line.versions.find(entry => entry.active)?.version ?? line.latest
    }
  }
  return tool.lines[0]?.latest ?? ''
}

/** 渲染一张卡片上的进度块；取消按钮由操作行的底排承载，与版本说明同排。 */
function renderProgress(tool) {
  const report = progress.get(tool.id)
  if (report === undefined) return null
  const fill = h('div', { class: 'progress-fill' })
  // 页面 CSP 是 `style-src 'self'`，把宽度写成 style 属性会被直接拒绝，填充块退回
  // CSS 里的默认宽度，于是百分比写着 42%、条却是满的。CSSOM 赋值不受该指令限制。
  // 不定进度靠样式表里的 `!important` 覆盖这里的内联宽度。
  fill.style.width = `${report.percent}%`
  return h('div', { class: 'progress' },
    h('div', { class: 'progress-head' },
      h('span', { text: report.phase }, report.transferred === '' ? null : h('span', { text: report.transferred })),
      h('span', { text: `${report.percent}%` })),
    h('div', {
      class: `progress-track${report.determinate ? '' : ' is-indeterminate'}`,
      role: 'progressbar',
      'aria-label': report.phase,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      // 总量未知时不报一个假的固定值，交给读屏读「不确定」。
      ...(report.determinate ? { 'aria-valuenow': String(report.percent) } : {}),
    }, fill))
}

/**
 * 渲染一张卡片的主要操作。
 *
 * 版本说明与按钮同处操作行的底排：说明只是一行文字，单独占行会在按钮上方空出一条
 * 与内容无关的高度，把整排卡片撑高。版本选择器仍独占一行——和按钮挤在一起时，像
 * JDK 这种「下拉 + 切换版本 + 更新 + 卸载」的卡片会把下拉压到只剩「版本」两个字，
 * 用户看不到当前版本号。
 *
 * @param tool - 卡片对应的工具视图。
 * @param meta - 版本说明，空串表示这行没有可说明的内容。
 */
function renderActions(tool, meta) {
  /** 操作行底排：版本说明靠左可省略，按钮靠右且不收缩。 */
  const footer = buttons => h('div', { class: 'card-footer' },
    meta === '' ? null : h('span', { class: 'card-meta', text: meta, title: meta }),
    buttons)

  if (installing === tool.id) {
    const report = progress.get(tool.id)
    const cancel = report?.cancellable === true
      ? h('div', { class: 'card-buttons' },
          h('button', {
            class: 'btn btn-quiet', type: 'button', text: view.labels.cancel,
            onclick: () => { void window.dshToolchain.cancel() },
          }))
      : null
    return h('div', { class: 'card-actions' }, renderProgress(tool), footer(cancel))
  }
  // 随包工具没有可用的操作，但版本说明仍要留在底排：它和按钮同处一行，抽掉整行
  // 会让这张卡片比同排其他卡片少一截。
  if (tool.bundled) return h('div', { class: 'card-actions' }, footer(null))

  const buttons = []
  let selector = null
  // 版本选择只在有多条大版本线时出现；单线工具的版本在 meta 行里直接显示，
  // 没有可选的东西就不该给下拉。
  let chosen = selectedVersion(tool)
  const bundledValue = BUNDLED_OPTION
  if (tool.installed) {
    // 安装已完成，之前记住的选择不再有意义；卸载后回到索引默认线。
    chosenVersions.delete(tool.id)
    const installedVersions = tool.lines.flatMap(line => line.versions.filter(entry => entry.installed))
    // 有随包副本可以切回去时，下拉里多一个选项：选中它表示停用市场版本、改用随包
    // 那份。它不是一个可安装的版本，因此只在这里出现，不进 lines。
    const fallback = tool.bundledFallback
    if (offersSelector(tool)) {
      const options = [...installedVersions.map(entry => h('option', {
        value: entry.version,
        selected: entry.active,
        text: `${view.labels.version} ${entry.version}`,
      }))]
      if (fallback !== undefined) {
        const label = fallback.version === ''
          ? `${view.bundledActiveLabel} ${fallback.name}`
          : `${view.bundledActiveLabel} ${fallback.name} ${fallback.version}`
        options.push(h('option', { value: bundledValue, selected: tool.inactive, text: label }))
      }
      selector = h('select', {
        class: 'card-select',
        'aria-label': view.labels.switchVersion,
      }, ...options)
      buttons.push(h('button', {
        class: 'btn', type: 'button', text: view.labels.switchVersion,
        onclick: () => {
          // 选中的是随包那份就走停用，其余走激活：两条路径改的都是 current 链接，
          // 但停用不碰已下载的版本目录。
          const target = selector.value
          void run(() => target === bundledValue
            ? window.dshToolchain.deactivate(tool.id)
            : window.dshToolchain.activate(tool.id, target), tool.id)
        },
      }))
    }
    if (tool.updateAvailable) {
      buttons.push(h('button', {
        class: 'btn btn-primary', type: 'button', text: view.labels.update,
        onclick: () => { void run(() => window.dshToolchain.install(tool.id, tool.updateVersion), tool.id) },
      }))
    }
    // 卸载要把整个工具重新下载一遍，误点代价高：第一次点击只把文案换成「确认卸载」，
    // 第二次才真的执行；几秒没人再点就自己还原，不会让卡片长期停在待执行状态。
    const awaiting = pendingUninstall === tool.id
    buttons.push(h('button', {
      class: 'btn btn-quiet', type: 'button',
      text: awaiting ? view.confirmUninstallLabel : view.labels.uninstall,
      onclick: () => {
        const target = tool.active === '' ? installedVersions[0]?.version : tool.active
        if (!awaiting) {
          armUninstall(tool.id)
          return
        }
        disarmUninstall()
        if (target !== undefined) void run(() => window.dshToolchain.uninstall(tool.id, target), tool.id)
      },
    }))
    return h('div', { class: 'card-actions' },
      selector === null ? null : h('div', { class: 'card-select-row' }, selector),
      footer(lockWhileInstalling(h('div', { class: 'card-buttons' }, ...buttons))))
  }

  // 未安装：多线工具给线选择器，单线工具直接把版本写在 meta 行。
  if (tool.offersLines) {
    const offered = tool.lines.map(line => line.latest)
    // 记住的选择在刷新索引后可能已经下架，回落到默认线，避免向主进程要一个不存在的
    // 版本。选择本身存在页面状态里：重绘会重建整个下拉，不记忆就会静默跳回第一条线。
    const remembered = chosenVersions.get(tool.id)
    if (remembered !== undefined && offered.includes(remembered)) chosen = remembered
    else chosenVersions.delete(tool.id)
    selector = h('select', {
      class: 'card-select',
      'aria-label': view.labels.version,
      onchange: event => { chosenVersions.set(tool.id, event.target.value) },
    }, ...tool.lines.map(line => h('option', {
      value: line.latest,
      selected: line.latest === chosen,
      text: `${view.labels.version} ${line.latest}`,
    })))
  }
  buttons.push(h('button', {
    class: 'btn btn-primary', type: 'button', text: view.labels.install,
    // 用记下的选择安装；读选项的值而不是闭包里的 `chosen`，避免重绘后两者不同步。
    onclick: () => {
      const target = selector === null ? chosen : selector.value
      void run(() => window.dshToolchain.install(tool.id, target), tool.id)
    },
  }))
  return h('div', { class: 'card-actions' },
    selector === null ? null : h('div', { class: 'card-select-row' }, selector),
    footer(lockWhileInstalling(h('div', { class: 'card-buttons' }, ...buttons))))
}

/**
 * 让下一次点击落在卸载的确认上。
 * @param id - 等待确认的工具 id；换卡片会把待确认状态转移过去。
 */
function armUninstall(id) {
  pendingUninstall = id
  window.clearTimeout(pendingUninstallTimer)
  pendingUninstallTimer = window.setTimeout(() => {
    pendingUninstall = ''
    render()
  }, UNINSTALL_CONFIRM_MS)
  render()
}

/** 清掉待确认状态与它的定时器。 */
function disarmUninstall() {
  window.clearTimeout(pendingUninstallTimer)
  pendingUninstall = ''
}

/**
 * 安装进行中把本卡片的操作按钮置灰。
 *
 * 主进程同一时刻只允许一个安装，点别的卡片只会换来一条「正在安装」的拒绝。与其让
 * 用户先点再读错误，不如直接表明这些按钮此刻不可用；正在安装的那张卡片走进度分支，
 * 不经过这里，它的取消按钮保持可点。
 *
 * @param row - 卡片的按钮行。
 * @returns 同一行，必要时已置灰。
 */
function lockWhileInstalling(row) {
  if (installing === '') return row
  for (const child of row.children) {
    if (child instanceof HTMLButtonElement) child.disabled = true
  }
  return row
}

/**
 * 卡片是否给出激活版本的下拉。
 *
 * 同时决定两件事：卡片给不给下拉控件，以及版本行要不要再报一次版本号——下拉里已经
 * 写着当前版本，底排再写一遍既重复又占宽度，多按钮卡片会把版本行挤到只剩省略号。
 *
 * @param tool - 卡片对应的工具视图。
 * @returns 需要下拉时为 true。
 */
function offersSelector(tool) {
  if (!tool.installed) return tool.offersLines
  const installedVersions = tool.lines.flatMap(line => line.versions.filter(entry => entry.installed))
  // 有随包副本可以切回去时也会出现下拉，那一项同样表示当前生效的版本。
  return installedVersions.length > 1 || tool.bundledFallback !== undefined
}

/** 版本说明行：未装显示将要装的版本与体积，已装显示当前版本或「已停用」。 */
function metaText(tool) {
  const active = tool.active
  // 已停用：版本还在磁盘上，但命令当前解析到随包那份。不能落到下面的"未装"分支，
  // 否则卡片会显示"版本 X"像是还没装，与磁盘上的状态不符。
  if (active === '' && tool.inactive) {
    const fallback = tool.bundledFallback
    // 这两个文案由视图顶层提供：`labels` 只放卡片控件上的短词，状态词不在其中。
    return fallback === undefined ? view.inactiveLabel : `${view.inactiveLabel} · ${fallback.name}`
  }
  if (active !== '') {
    const entry = tool.lines.flatMap(line => line.versions).find(item => item.version === active)
    const size = entry?.size === '' ? '' : ` · ${entry?.size ?? ''}`
    // 下拉已经显示当前版本，这里只报体积，避免同一信息出现两次。
    return offersSelector(tool) ? size.replace(' · ', '') : `${view.labels.installedTag} ${active}${size}`
  }
  const line = tool.lines[0]
  const entry = line?.versions.find(item => item.version === line.latest)
  const size = entry?.size === '' ? '' : ` · ${entry?.size ?? ''}`
  if (line === undefined) return ''
  // 多线工具的选择器已显示版本，这里只报体积，避免同一信息出现两次。
  return tool.offersLines ? `${size.replace(' · ', '')}` : `${view.labels.version} ${line.latest}${size}`
}

/**
 * 命令行的完整文本。
 *
 * 卡片上一行放不下 rust、sqlite 这类多命令工具，因此单行省略、悬停看全：数量、
 * 命令名与名称一致时都直接给出，不让用户为了知道装完能得到什么命令去翻文档。
 */
function commandText(tool) {
  if (tool.commands.length === 0) return ''
  return `${view.labels.commands}: ${tool.commands.join(' · ')}`
}

/** 渲染一张卡片。 */
function renderCard(tool) {
  // 停用时标签跟着改：版本目录还在，但当前生效的是随包副本，写着「已安装」会和
  // 下一行的「已停用」自相矛盾。
  const tag = tool.bundled
    ? h('span', { class: 'card-tag', text: view.labels.bundledTag })
    : tool.inactive
      ? h('span', { class: 'card-tag', text: view.inactiveLabel })
      : tool.installed
        ? h('span', { class: 'card-tag is-installed', text: view.labels.installedTag })
        : null
  const meta = metaText(tool)
  const commands = commandText(tool)
  const error = errors.get(tool.id)
  return h('article', { class: 'card' },
    h('div', { class: 'card-head' },
      h('h3', { class: 'card-name', text: tool.name, title: tool.name }), tag),
    h('p', { class: 'card-desc', text: tool.description }),
    commands === '' ? null : h('div', { class: 'card-commands', text: commands, title: commands }),
    // 提示是一句本地化说明，原始的技术原因留在 title 里，供排查时查看。
    error === undefined ? null : h('div', {
      class: 'card-error', role: 'alert', text: error.text,
      title: error.detail === '' ? undefined : error.detail,
    }),
    renderActions(tool, meta),
  )
}

/** 渲染底部的内置清单面板。 */
function renderBundled() {
  const panel = el('bundled-panel')
  panel.hidden = !bundledOpen
  if (!bundledOpen) return
  el('bundled-heading').textContent = view.bundled.heading
  el('bundled-hint').textContent = view.bundled.hint
  el('bundled-close').setAttribute('aria-label', view.bundled.heading)
  el('bundled-close').textContent = '×'
  el('bundled-list').replaceChildren(...view.bundled.tools.map(entry => h('li', { class: 'bundled-row' },
    h('span', { class: 'bundled-name', text: entry.name }),
    // 版本读不到时留空而不是显示占位符：空着说明"版本未知"，也能让命令行独占宽度。
    entry.version === '' ? null : h('span', { class: 'bundled-version', text: entry.version }),
    h('span', { class: 'bundled-commands', text: entry.commands.join(' · '), title: entry.commands.join(' · ') }),
  )))
}

/** 渲染整个窗口。 */
function render() {
  if (view === undefined) return
  document.documentElement.lang = view.locale
  document.title = view.title
  el('search').placeholder = view.searchPlaceholder
  // 占位符在多半读屏里不作为名称；给它一个显式标签。
  el('search').setAttribute('aria-label', view.searchPlaceholder)
  el('refresh').textContent = refreshPending ? view.refreshingLabel : view.refreshLabel
  el('refresh').disabled = refreshPending
  // 视图带来的提示优先；没有时用界面自己的（刷新失败这类主进程不会发视图的错误）。
  const notice = view.notice === '' ? localNotice : view.notice
  el('notice').hidden = notice === ''
  el('notice').textContent = notice
  el('summary').replaceChildren(
    h('span', { text: view.summaryLabel }),
    h('span', { class: 'spacer' }),
    // 随包清单不占卡片网格，否则用户会以为它也能装、也能卸；入口放在底部状态栏。
    h('button', {
      id: 'bundled-toggle',
      class: 'link-button',
      type: 'button',
      'aria-expanded': bundledOpen ? 'true' : 'false',
      text: view.bundled.label,
      onclick: () => { bundledOpen = !bundledOpen; render() },
    }),
    h('span', { text: view.sourceLabel }),
  )
  renderCategories()
  const tools = visibleTools()
  el('grid').replaceChildren(...tools.map(renderCard))
  el('grid').hidden = tools.length === 0
  el('empty').hidden = tools.length !== 0
  el('empty').textContent = view.tools.length === 0 ? view.emptyLabel : view.noMatchesLabel
  renderBundled()
}

/**
 * 执行一次操作，把失败显示在对应卡片上。
 *
 * 失败不弹全局对话框：一次安装失败只和那张卡片有关，弹窗会打断其余浏览。
 *
 * 无论成功、失败还是取消，操作结束都要清掉这张卡片的进行中状态。主进程只在成功时
 * 上报进度 100，失败与取消没有终态事件；只靠进度判断的话，卡片会永远停在进度条上，
 * 连「安装」按钮都回不来。清理只针对本卡片的 id，避免别的卡片操作失败时误清正在
 * 安装的那张。
 *
 * @param action - 交给主进程的动作。
 * @param id - 动作归属的卡片 id；刷新索引这类全局动作没有归属。
 */
async function run(action, id) {
  // 任何别的操作都让待确认的卸载失效，避免过一会儿用户以为点的是刚看的那张卡片。
  if (id !== undefined) disarmUninstall()
  errors.delete(id)
  render()
  let ok = true
  try {
    await action()
  } catch (error) {
    ok = false
    if (id !== undefined) {
      const message = errorMessage(error)
      // 取消是用户主动行为，不是失败：恢复卡片即可，不该留下一条错误。
      if (!message.includes(CANCELLED)) {
        errors.set(id, message.includes(BUSY)
          ? { text: view.installBusyLabel, detail: '' }
          : { text: view.installFailedLabel, detail: message })
      }
    }
  } finally {
    if (id !== undefined && installing === id) {
      installing = ''
      progress.delete(id)
    }
    render()
  }
  return ok
}

/**
 * 一条 IPC 失败的说明文本。
 *
 * Electron 会把主进程的错误包成 `Error invoking remote method 'channel': Error: …`，
 * 前缀是传输细节，卡片上只留主进程给的那半句。
 *
 * @param error - 捕获到的失败。
 * @returns 去掉传输前缀的说明。
 */
function errorMessage(error) {
  const text = error instanceof Error ? error.message : String(error)
  return text.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

/** 拉取最新视图并重绘。 */
async function reload() {
  view = await window.dshToolchain.status()
  // 刷新后旧的错误提示多半已经过期，清掉避免残留误导。
  errors.clear()
  localNotice = ''
  render()
}

el('search').addEventListener('input', event => {
  disarmUninstall()
  query = event.target.value
  render()
})

el('refresh').addEventListener('click', () => {
  refreshPending = true
  render()
  void run(async () => { await window.dshToolchain.refresh() }, undefined)
    // 全局动作没有归属卡片，失败只能写在顶部提示条里：否则界面恢复如常，用户以为
    // 索引已经刷新过。
    .then(ok => { localNotice = ok ? '' : view.refreshFailedLabel; render() })
    .finally(() => { refreshPending = false; render() })
})

window.dshToolchain.subscribe(next => {
  disarmUninstall()
  view = next
  // 主进程发来新状态说明有进展，界面自己那条提示已经过期。
  localNotice = ''
  render()
})

window.dshToolchain.onProgress(report => {
  if (report.percent >= 100) progress.delete(report.id)
  else progress.set(report.id, report)
  // 安装结束时安装态由状态广播收尾，这里只驱动进度区。
  if (report.percent >= 100) installing = ''
  else installing = report.id
  render()
})

// 面板按浮层惯例收起：点外部或按 Esc。两者都只改界面状态，不触发任何安装动作。
el('bundled-close').addEventListener('click', () => { bundledOpen = false; render() })
document.addEventListener('click', (event) => {
  if (!bundledOpen) return
  const target = event.target
  if (!(target instanceof Element)) return
  // 用 closest 而不是身份比较：点开面板时 render() 会重建底部按钮，事件冒泡到这里
  // 时 `event.target` 已经是脱离文档的旧节点，与重新取出的按钮不是同一个对象。
  if (target.closest('#bundled-toggle') !== null || target.closest('#bundled-panel') !== null) return
  bundledOpen = false
  render()
})
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !bundledOpen) return
  bundledOpen = false
  render()
})

void reload().catch(error => {
  // 主进程正常情况下会兜底返回一个带提示的空视图；能到这里说明连那一步也失败了。
  // 此时没有语言包可用，只把空态区域露出来，别让窗口停在空白页上。
  if (view !== undefined) {
    el('grid').hidden = true
    el('empty').hidden = false
    el('empty').textContent = view.loadFailedLabel
    el('empty').title = errorMessage(error)
  }
})
