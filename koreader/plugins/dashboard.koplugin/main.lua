--[[--
ROBN4 Dashboard — displays a server-rendered e-ink dashboard PNG.

The device does no data work: the renderer produces a 1072x1448 grayscale PNG
plus a ~200 byte JSON manifest. This plugin fetches the manifest first (cheap),
only downloads the image when `rendered_at` has moved, and keeps wifi up for the
shortest possible time.

Honesty rule: the PNG carries a clock from the moment it was RENDERED, which may
be well in the past. Whenever the wind observation in it (or, failing that, the
render) is older than `stale_after`, a badge is drawn over the footer saying so.
]]

local Blitbuffer = require("ffi/blitbuffer")
local BottomContainer = require("ui/widget/container/bottomcontainer")
local DataStorage = require("datastorage")
local Device = require("device")
local Dispatcher = require("dispatcher")
local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local GestureRange = require("ui/gesturerange")
local ImageWidget = require("ui/widget/imagewidget")
local InfoMessage = require("ui/widget/infomessage")
local InputContainer = require("ui/widget/container/inputcontainer")
local InputDialog = require("ui/widget/inputdialog")
local LuaSettings = require("luasettings")
local NetworkMgr = require("ui/network/manager")
local OverlapGroup = require("ui/widget/overlapgroup")
local RightContainer = require("ui/widget/container/rightcontainer")
local Size = require("ui/size")
local TextWidget = require("ui/widget/textwidget")
local UIManager = require("ui/uimanager")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local lfs = require("libs/libkoreader-lfs")
local logger = require("logger")
local sha2 = require("ffi/sha2")
local _ = require("gettext")
local Screen = Device.screen

-- networking (all bundled with KOReader)
local socket = require("socket")
local socket_url = require("socket.url")
local socketutil = require("socketutil")
local http = require("socket.http")
local https = require("ssl.https")
local ltn12 = require("ltn12")

local DEFAULTS = {
    -- Published by .github/workflows/render.yml every 15 minutes.
    -- A saved setting overrides this, so an existing install keeps its own URL.
    base_url     = "https://chenrisius.github.io/robn4-kindle-dashboard",
    min_interval = 600,    -- never hit the network more often than this (s)
    stale_after  = 1800,   -- draw the staleness badge past this age (s)
    view         = "marine",  -- which dashboard to show; see VIEWS below
}

-- The dashboards published side by side at base_url. Each has its own manifest,
-- its own cache file and its own last-checked time, so switching between them
-- never makes one look like the other is stale. Adding a third is one row.
local VIEWS = {
    { id = "marine", label = "Marine",   manifest = "dashboard.json", cache = "dashboard.png" },
    { id = "daily",  label = "Daily",    manifest = "daily.json",     cache = "daily.png" },
}

-- ---------------------------------------------------------------- helpers --

local function decodeJson(str)
    if type(str) ~= "string" or str == "" then return nil end
    -- rapidjson ships with current KOReader; dkjson is the older fallback
    for _, mod in ipairs({ "rapidjson", "json" }) do
        local got, lib = pcall(require, mod)
        if got and lib and lib.decode then
            local ok, obj = pcall(lib.decode, str)
            if ok and type(obj) == "table" then return obj end
        end
    end
    return nil
end

--- GET `url` into `sink`. Returns true, or nil plus a message.
local function httpGet(url, sink)
    local parsed = socket_url.parse(url)
    if not parsed or not parsed.scheme then return nil, "bad URL" end
    local requester = (parsed.scheme == "https") and https or http

    socketutil:set_timeout(10, 40)
    -- request{} must be INSIDE the closure or pcall can't catch its errors
    local ok, code = pcall(function()
        return socket.skip(1, requester.request{
            url = url,
            method = "GET",
            sink = sink,
            headers = { ["User-Agent"] = "KOReader-dashboard/1.0" },
        })
    end)
    socketutil:reset_timeout()

    if not ok then return nil, tostring(code) end
    if code == nil then return nil, "no response" end
    if code ~= 200 then return nil, "HTTP " .. tostring(code) end
    return true
end

local function joinUrl(base, name)
    if base:sub(-1) == "/" then return base .. name end
    return base .. "/" .. name
end

local function fileExists(path)
    return path ~= nil and lfs.attributes(path, "mode") == "file"
end

--- SHA-256 of a file as lowercase hex, or nil if it cannot be read back.
local function fileSha256(path)
    local fh = io.open(path, "rb")
    if not fh then return nil end
    local data = fh:read("*a")
    fh:close()
    return data and sha2.sha256(data)
end

local function humanAge(seconds)
    if seconds < 90 then return "just now" end
    local m = math.floor(seconds / 60)
    if m < 60 then return string.format("%dm", m) end
    return string.format("%dh %02dm", math.floor(m / 60), m % 60)
end

-- ------------------------------------------------------------ the display --

local DashboardView = InputContainer:extend{
    image_path = nil,
    image_w = nil,     -- from the manifest, so we can pick the scaling mode
    image_h = nil,
    badge_text = nil,
    on_refresh = nil,
    on_switch = nil,   -- hop to the other dashboard
    on_closed = nil,   -- lets the plugin forget a view the user dismissed
}

function DashboardView:init()
    self.dimen = Geom:new{ x = 0, y = 0, w = Screen:getWidth(), h = Screen:getHeight() }
    self.covers_fullscreen = true

    if Device:isTouchDevice() then
        self.ges_events = {
            Tap = { GestureRange:new{ ges = "tap", range = self.dimen } },
        }
    end
    if Device:hasKeys() then
        self.key_events = {
            Close = { { Device.input.group.Back } },
        }
    end
    self[1] = self:build()
end

function DashboardView:build()
    -- scale_factor = 1 keeps the native bitmap untouched — no resampling, which
    -- is what preserves 300ppi hairlines and the hatch patterns. Passing only
    -- width/height (scale_factor nil) would instead STRETCH to those dimensions
    -- ignoring aspect ratio, going through a resample path even at 1:1.
    -- The manifest tells us the render's size, so we can check before decoding
    -- and fall back to best-fit (0) only if it isn't the panel's exact size.
    local exact = (self.image_w == self.dimen.w and self.image_h == self.dimen.h)
    local image = ImageWidget:new{
        file = self.image_path,
        width = self.dimen.w,
        height = self.dimen.h,
        scale_factor = exact and 1 or 0,
        -- MUST stay false. ImageCache keys on
        --   "image|<path>|<width>|<height>|<alpha>"
        -- (imagewidget.lua:147) with no mtime, size or content hash. Because
        -- scale_factor is always non-nil here, width/height go into that key as
        -- nil, and our cache path never changes -- so the key is byte-identical
        -- on every refresh. With caching on, the second and later refreshes in
        -- one KOReader session re-display the FIRST decode: fetch() downloads
        -- the new PNG, os.rename swaps it in, and the panel still shows the old
        -- numbers. Worse, the staleness badge is computed from the manifest,
        -- which DID update, so the stale image renders with no badge at all --
        -- the dashboard lying about its age, which is the one failure this
        -- whole design exists to prevent.
        -- Caching is pointless here anyway: a 1072x1448 one-shot bitmap is
        -- ~1.5 MB of the shared cache budget, evicting icons to store something
        -- that is replaced every 15 minutes. false also sets _bb_disposable,
        -- so the buffer is freed when the view closes.
        file_do_cache = false,
    }

    if not self.badge_text then
        return OverlapGroup:new{ dimen = self.dimen:copy(), image }
    end

    -- Badge sits over the footer: when the image is stale, provenance text is
    -- the least costly thing on the page to cover.
    local badge = FrameContainer:new{
        background = Blitbuffer.COLOR_WHITE,
        bordersize = Size.border.thick,
        margin = 0,
        padding = Size.padding.small,
        TextWidget:new{
            text = self.badge_text,
            face = Font:getFace("cfont", 20),
        },
    }
    return OverlapGroup:new{
        dimen = self.dimen:copy(),
        image,
        BottomContainer:new{
            dimen = self.dimen:copy(),
            RightContainer:new{
                dimen = Geom:new{ w = self.dimen.w, h = badge:getSize().h },
                badge,
            },
        },
    }
end

function DashboardView:onShow()
    -- Always a full refresh: partial updates leave ghosting across a page this
    -- dense, and the dashboard changes everywhere at once anyway.
    UIManager:setDirty(self, function() return "full", self.dimen end)
    return true
end

function DashboardView:onCloseWidget()
    if self.on_closed then self.on_closed() end
    UIManager:setDirty(nil, function() return "full", self.dimen end)
end

function DashboardView:onTap(_, ges)
    -- left third refreshes, right third switches dashboard, middle closes.
    -- Thirds rather than halves because the two useful actions have to be
    -- reachable without looking, and the middle is where a stray tap lands.
    local x = ges and ges.pos and ges.pos.x
    if x and x < self.dimen.w / 3 then
        if self.on_refresh then self.on_refresh() end
    elseif x and x > self.dimen.w * 2 / 3 and self.on_switch then
        self.on_switch()
    else
        UIManager:close(self)
    end
    return true
end

function DashboardView:onClose()
    UIManager:close(self)
    return true
end

-- ------------------------------------------------------------- the plugin --

local Dashboard = WidgetContainer:extend{
    name = "dashboard",
    is_doc_only = false,
}

function Dashboard:init()
    self.settings = LuaSettings:open(DataStorage:getSettingsDir() .. "/dashboard.lua")
    self.cache_dir = DataStorage:getDataDir() .. "/cache/dashboard"
    if lfs.attributes(self.cache_dir, "mode") ~= "directory" then
        lfs.mkdir(DataStorage:getDataDir() .. "/cache")
        lfs.mkdir(self.cache_dir)
    end
    -- Before there were two dashboards the manifest lived under one key. Move
    -- it across once so an existing install does not re-download an image it
    -- already has on disk; the cache file was already called dashboard.png.
    local legacy = self.settings:readSetting("last_manifest")
    if legacy ~= nil and self.settings:readSetting("last_manifest_marine") == nil then
        self.settings:saveSetting("last_manifest_marine", legacy)
        self.settings:saveSetting("last_checked_marine",
                                  self.settings:readSetting("last_checked") or 0)
        -- saveSetting(key, nil) rather than delSetting(key): LuaSettings stores
        -- straight into a table, so assigning nil removes the key in every
        -- version. This runs at init on an existing install, where a missing
        -- method would mean the plugin crashes on every start -- and that is
        -- not something this repo can test before the Kindle sees it.
        self.settings:saveSetting("last_manifest", nil)
        self.settings:saveSetting("last_checked", nil)
        self.settings:flush()
    end
    self:onDispatcherRegisterActions()
    self.ui.menu:registerToMainMenu(self)
end

function Dashboard:get(key)
    local v = self.settings:readSetting(key)
    if v == nil then return DEFAULTS[key] end
    return v
end

-- NB: deliberately not called :view(). `self.view` is the on-screen widget.
function Dashboard:viewIndex()
    local id = self:get("view")
    for i, v in ipairs(VIEWS) do
        if v.id == id then return i end
    end
    return 1   -- a saved id we no longer publish must not brick the plugin
end

function Dashboard:currentView() return VIEWS[self:viewIndex()] end
function Dashboard:imagePath()   return self.cache_dir .. "/" .. self:currentView().cache end
function Dashboard:manifestKey() return "last_manifest_" .. self:currentView().id end
function Dashboard:checkedKey()  return "last_checked_"  .. self:currentView().id end

--- Hop to the next dashboard and paint it from cache immediately.
function Dashboard:switchView()
    local next_i = self:viewIndex() % #VIEWS + 1
    self.settings:saveSetting("view", VIEWS[next_i].id)
    self.settings:flush()
    if self.view then
        UIManager:close(self.view)
        self.view = nil
    end
    self:show()
end

function Dashboard:onDispatcherRegisterActions()
    Dispatcher:registerAction("dashboard_show", {
        category = "none", event = "ShowDashboard",
        title = _("Show dashboard"), general = true,
    })
    Dispatcher:registerAction("dashboard_switch", {
        category = "none", event = "SwitchDashboard",
        title = _("Switch dashboard"), general = true,
    })
end

function Dashboard:onSwitchDashboard()
    self:switchView()
    return true
end

function Dashboard:onShowDashboard()
    self:show()
    return true
end

--- Radio list over VIEWS, so adding a dashboard adds its menu entry too.
local function view_menu(plugin)
    local items = {}
    for i, v in ipairs(VIEWS) do
        items[i] = {
            text = v.label,
            checked_func = function() return plugin:viewIndex() == i end,
            radio = true,
            keep_menu_open = false,
            callback = function()
                plugin.settings:saveSetting("view", v.id)
                plugin.settings:flush()
                if plugin.view then
                    UIManager:close(plugin.view)
                    plugin.view = nil
                end
                plugin:show()
            end,
        }
    end
    return items
end

function Dashboard:addToMainMenu(menu_items)
    menu_items.dashboard = {
        text = _("ROBN4 Dashboard"),
        sorting_hint = "tools",
        sub_item_table = {
            {
                text_func = function()
                    return _("Show dashboard") .. ": " .. self:currentView().label
                end,
                keep_menu_open = false,
                callback = function() self:show() end,
            },
            {
                text = _("Refresh now"),
                keep_menu_open = false,
                callback = function() self:show(true) end,
            },
            {
                text = _("Set dashboard URL"),
                keep_menu_open = true,
                callback = function(touchmenu_instance) self:editUrl(touchmenu_instance) end,
            },
            {
                text = _("Which dashboard"),
                separator = true,
                sub_item_table = view_menu(self),
            },
        },
    }
end

function Dashboard:editUrl(touchmenu_instance)
    local dialog
    dialog = InputDialog:new{
        title = _("Dashboard base URL"),
        input = self:get("base_url"),
        input_hint = "https://example.com/dash",
        description = _("Folder containing dashboard.json and dashboard.png."),
        buttons = {{
            { text = _("Cancel"), id = "close",
              callback = function() UIManager:close(dialog) end },
            { text = _("Save"), is_enter_default = true,
              callback = function()
                  local v = dialog:getInputText()
                  self.settings:saveSetting("base_url", v)
                  self.settings:flush()
                  UIManager:close(dialog)
                  if touchmenu_instance then touchmenu_instance:updateItems() end
              end },
        }},
    }
    UIManager:show(dialog)
    dialog:onShowKeyboard()
end

--- Read the cached manifest, if any.
function Dashboard:cachedManifest()
    return self.settings:readSetting(self:manifestKey())
end

--- Pull manifest, then the image only if it actually changed.
--  Returns true when a NEW image landed on disk.
function Dashboard:fetch()
    local base = self:get("base_url")
    if base == nil or base == "" then
        return false, _("No dashboard URL set yet.")
    end

    local body = {}
    local ok, err = httpGet(joinUrl(base, self:currentView().manifest), ltn12.sink.table(body))
    if not ok then
        logger.warn("dashboard: manifest fetch failed -", self:currentView().id, "-", err)
        return false, err
    end

    local manifest = decodeJson(table.concat(body))
    if not manifest or not manifest.rendered_at then
        logger.warn("dashboard: manifest did not parse -", self:currentView().id)
        return false, _("Manifest was not valid JSON.")
    end

    -- Has the PICTURE changed? sha256 answers that; rendered_at only says the
    -- renderer ran, which it does every 15 minutes whether or not a pixel
    -- moved. The daily dashboard has no clock on it, so it renders
    -- byte-identical for hours at a time and comparing render times would
    -- re-download ~48 KB to redraw what is already on screen.
    -- rendered_at stays as the fallback for a manifest published before
    -- sha256 existed, so an old render on the branch still behaves.
    local cached = self:cachedManifest()
    local same_image = cached and fileExists(self:imagePath()) and (
        (manifest.sha256 and cached.sha256 and manifest.sha256 == cached.sha256)
        or (not manifest.sha256 and cached.rendered_at == manifest.rendered_at))

    if same_image then
        -- info, not dbg: this is the whole point of carrying a hash, and
        -- crash.log is the only way to see whether it works on the device.
        -- At most one line per min_interval, so it is not noise.
        logger.info("dashboard: unchanged, skipped download -", self:currentView().id,
                    manifest.sha256 and "sha256 match" or "rendered_at match",
                    "- saved", manifest.bytes or "?", "bytes")
        -- Store the NEW manifest even though no bytes moved. A render at this
        -- moment produced these same pixels, so what is on screen is current
        -- as of now and the staleness badge has to say so. Keeping the old
        -- rendered_at here would make a perfectly current dashboard accuse
        -- itself of being stale.
        self.settings:saveSetting(self:manifestKey(), manifest)
        self.settings:saveSetting(self:checkedKey(), os.time())
        self.settings:flush()
        return false, nil, manifest
    end
    -- Names the view: with two dashboards sharing one log, "new render" on its
    -- own cannot be attributed to either, and the log is the only instrument
    -- this device has.
    logger.info("dashboard: new render -", self:currentView().id,
                manifest.rendered_iso or manifest.rendered_at,
                "-", manifest.summary or "")

    -- Download to a temp path and only swap on success, so a failed or truncated
    -- transfer can never replace a good cached image.
    local tmp = self:imagePath() .. ".part"
    local fh = io.open(tmp, "wb")
    if not fh then return false, _("Could not open the cache file for writing.") end

    local ok2, err2 = httpGet(joinUrl(base, manifest.image or self:currentView().cache), ltn12.sink.file(fh))
    if not ok2 then
        os.remove(tmp)
        return false, err2
    end
    local size = lfs.attributes(tmp, "size")
    if not size or size < 1024 then
        os.remove(tmp)
        return false, _("Downloaded image was too small to be real.")
    end
    -- HTTP 200 and a plausible size do not make it the picture the manifest
    -- describes. A damaged file, or the previous render still held by the CDN,
    -- would otherwise be stored under the NEW manifest and shown as current.
    -- Hashed from disk, so a bad write counts too. A mismatch keeps the old
    -- image AND the old manifest, so the badge goes on ageing the old picture
    -- and the next refresh tries again. There is no way past this check; only a
    -- manifest that carries no sha256 skips it.
    if manifest.sha256 then
        local got = fileSha256(tmp)
        if got ~= manifest.sha256 then
            os.remove(tmp)
            logger.warn("dashboard: image rejected -", self:currentView().id, "- got", size,
                        "bytes, manifest says", manifest.bytes or "?", "- sha256",
                        got or "unreadable", "wanted", manifest.sha256)
            return false, _("Downloaded image did not match its checksum.")
        end
    end

    -- Rename first: on POSIX that atomically replaces the old image. Only fall
    -- back to remove-then-rename if that fails, so a rename error can't leave
    -- us with no cached image at all.
    local renamed = os.rename(tmp, self:imagePath())
    if not renamed then
        os.remove(self:imagePath())
        renamed = os.rename(tmp, self:imagePath())
        if not renamed then
            os.remove(tmp)
            return false, _("Could not replace the cached image.")
        end
    end

    logger.info("dashboard: image cached -", self:currentView().id, size, "bytes",
                manifest.sha256 and "- sha256 ok" or "- no sha256 to check")
    self.settings:saveSetting(self:manifestKey(), manifest)
    self.settings:saveSetting(self:checkedKey(), os.time())
    self.settings:flush()
    return true, nil, manifest
end

function Dashboard:staleBadge()
    local m = self:cachedManifest()
    if not m or not m.rendered_at then return nil end
    local limit = self:get("stale_after")
    -- Age the MEASUREMENT when the manifest dates it. Ageing the render instead
    -- let wind that was already 20 minutes old at render go another 30 unbadged.
    if type(m.obs_at) == "number" then
        local obs_age = os.time() - m.obs_at
        if obs_age >= limit then
            return string.format("STALE — wind obs %s old", humanAge(obs_age))
        end
    end
    local age = os.time() - m.rendered_at
    if age < limit then return nil end
    -- literal UTF-8 em dash rather than a \u{} escape: that escape is a LuaJIT
    -- extension and would fail under plain Lua 5.1
    return string.format("STALE — %s old", humanAge(age))
end

function Dashboard:cancelBadgeCheck()
    if self.badge_task then
        UIManager:unschedule(self.badge_task)
        self.badge_task = nil
    end
end

--- The badge is decided when the view is painted, so a dashboard left open would
--  keep saying FRESH forever. Repaint once when it is due to go stale, then once
--  per `stale_after` so the age printed in the badge keeps moving.
function Dashboard:scheduleBadgeCheck()
    self:cancelBadgeCheck()
    local m = self:cachedManifest()
    if not m or not m.rendered_at then return end
    local limit = self:get("stale_after")
    local since = type(m.obs_at) == "number" and math.min(m.obs_at, m.rendered_at) or m.rendered_at
    local due = since + limit - os.time()
    if due <= 0 then due = limit end
    self.badge_task = function()
        self.badge_task = nil
        if self.view then self:render("timer") end
    end
    UIManager:scheduleIn(due + 1, self.badge_task)
end

--- Timers do not run while the Kindle sleeps, so check again on wake.
function Dashboard:onResume()
    if self.view and self:staleBadge() ~= self.view.badge_text then self:render("wake") end
end

function Dashboard:onCloseWidget()
    self:cancelBadgeCheck()
end

--- `why` says what caused the paint (open, refresh, timer or wake). It only goes
--  to the log, so crash.log can show which path put a badge on screen.
function Dashboard:render(why)
    if not fileExists(self:imagePath()) then return end
    if self.view then
        UIManager:close(self.view)
        self.view = nil
    end
    local m = self:cachedManifest() or {}
    self.view = DashboardView:new{
        image_path = self:imagePath(),
        image_w = m.width,
        image_h = m.height,
        badge_text = self:staleBadge(),
        on_refresh = function() self:show(true) end,
        on_switch = (#VIEWS > 1) and function() self:switchView() end or nil,
        on_closed = function()
            self.view = nil
            self:cancelBadgeCheck()
        end,
    }
    UIManager:show(self.view)
    if self.view.badge_text then
        logger.info("dashboard: badge drawn -", self:currentView().id, why, "-", self.view.badge_text)
    end
    self:scheduleBadgeCheck()
end

--- Show the dashboard. Cached image goes up immediately; the network is only
--  touched if the cache is older than `min_interval`, or `force` is set.
function Dashboard:show(force)
    local had_cache = fileExists(self:imagePath())
    -- Only paint if nothing is on screen yet. Re-rendering an already-visible
    -- view costs a second full e-ink refresh for no visual change, which is the
    -- difference between a snappy refresh tap and two seconds of flashing.
    if had_cache and not self.view then self:render("open") end

    local last = self.settings:readSetting(self:checkedKey()) or 0
    local fresh_enough = (os.time() - last) < self:get("min_interval")
    if had_cache and fresh_enough and not force then
        return
    end

    if not had_cache and (self:get("base_url") or "") == "" then
        UIManager:show(InfoMessage:new{
            text = _("Set the dashboard URL first:\nTools > ROBN4 Dashboard > Set dashboard URL"),
        })
        return
    end

    -- runWhenOnline does NOT call back if the connection attempt fails -- its
    -- own docs say so: "it will just attempt to re-connect, *without* running
    -- the callback". Left alone, a refresh tap with no wifi is answered by
    -- total silence. This flag plus a deadline turns that into a message.
    local started = false
    NetworkMgr:runWhenOnline(function()
        started = true
        -- Captured before the fetch, which may move the cached manifest on.
        local badge_before = self:staleBadge()
        local updated, err = self:fetch()
        -- Wifi is the dominant battery cost here, so it goes down the moment
        -- the transfer resolves - success or failure.
        if NetworkMgr:isWifiOn() and NetworkMgr.turnOffWifi then
            NetworkMgr:turnOffWifi()
        end

        if updated then
            self:render("refresh")   -- the image genuinely changed, so the refresh earns itself
        elseif err then
            if had_cache then
                -- Keep the cached image on screen and just say why it is old.
                -- No re-render: the pixels are identical, so repainting would
                -- only cost another full refresh.
                UIManager:show(InfoMessage:new{
                    text = string.format("%s\n%s", _("Could not refresh:"), tostring(err)),
                    timeout = 4,
                })
            else
                UIManager:show(InfoMessage:new{
                    text = string.format("%s\n%s", _("Could not load dashboard:"), tostring(err)),
                })
            end
        elseif not had_cache then
            self:render("refresh")
        elseif self:staleBadge() ~= badge_before then
            -- No new image, but its age changed: a render just confirmed these
            -- pixels, so a STALE badge has to come off (or go on). Guarded by
            -- the comparison because a repaint costs a full e-ink refresh, and
            -- most skipped downloads change nothing visible at all.
            self:render("refresh")
        end
    end)

    -- Fires only if the callback above never even began, i.e. we never got
    -- online. `started` is set on entry, so a merely slow fetch won't trip it.
    UIManager:scheduleIn(25, function()
        if not started then
            logger.warn("dashboard: never got online; refresh abandoned -", self:currentView().id)
            UIManager:show(InfoMessage:new{
                text = _("Could not get online to refresh.\nShowing the last image."),
                timeout = 5,
            })
        end
    end)
end

return Dashboard
