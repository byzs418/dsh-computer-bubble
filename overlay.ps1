param(
  [Parameter(Mandatory = $true)][string]$Origin,
  [Parameter(Mandatory = $true)][string]$Token
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Xaml
Add-Type -AssemblyName System.Net.Http

$script:baseUrl = $Origin.TrimEnd('/') + '/api/computer-bubble-overlay/' + $Token
$script:stateUrl = $script:baseUrl + '/state'
$script:discussUrl = $script:baseUrl + '/discuss'
$script:decisionUrl = $script:baseUrl + '/decision'
$script:balanceUrl = $script:baseUrl + '/balance/refresh'

$script:dataDir = Join-Path $env:LOCALAPPDATA 'dsh-computer-bubble'
$script:pidFile = Join-Path $script:dataDir 'overlay.pid'
$script:prefsFile = Join-Path $script:dataDir 'overlay-prefs.json'
try { [void](New-Item -ItemType Directory -Force -Path $script:dataDir) } catch {}

# Replace a previous overlay left behind by an abrupt host reload.
try {
  if (Test-Path -LiteralPath $script:pidFile) {
    $oldText = Get-Content -LiteralPath $script:pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    $oldId = 0
    if ([int]::TryParse([string]$oldText, [ref]$oldId) -and $oldId -gt 0 -and $oldId -ne $PID) {
      $old = Get-Process -Id $oldId -ErrorAction SilentlyContinue
      if ($null -ne $old -and $old.ProcessName -match '^(powershell|pwsh)$') {
        try { $old.Kill(); [void]$old.WaitForExit(1500) } catch {}
      }
    }
  }
} catch {}
try { [IO.File]::WriteAllText($script:pidFile, [string]$PID, [Text.Encoding]::ASCII) } catch {}

$script:brushConverter = New-Object System.Windows.Media.BrushConverter

$templateXaml = @'
<ControlTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" TargetType="Button">
  <Border x:Name="border" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8" Padding="{TemplateBinding Padding}">
    <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center" RecognizesAccessKey="False"/>
  </Border>
  <ControlTemplate.Triggers>
    <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="border" Property="Opacity" Value="0.88"/></Trigger>
    <Trigger Property="IsPressed" Value="True"><Setter TargetName="border" Property="Opacity" Value="0.78"/></Trigger>
    <Trigger Property="IsEnabled" Value="False"><Setter TargetName="border" Property="Opacity" Value="0.42"/></Trigger>
  </ControlTemplate.Triggers>
</ControlTemplate>
'@
$script:buttonTemplate = [System.Windows.Markup.XamlReader]::Parse($templateXaml)

$wideButtonXaml = @'
<ControlTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" TargetType="Button">
  <Border x:Name="border" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="{TemplateBinding BorderThickness}" CornerRadius="8" Padding="{TemplateBinding Padding}">
    <ContentPresenter HorizontalAlignment="Stretch" VerticalAlignment="Center"/>
  </Border>
  <ControlTemplate.Triggers>
    <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="border" Property="Background" Value="#22FFFFFF"/></Trigger>
    <Trigger Property="IsPressed" Value="True"><Setter TargetName="border" Property="Opacity" Value="0.78"/></Trigger>
    <Trigger Property="IsEnabled" Value="False"><Setter TargetName="border" Property="Opacity" Value="0.42"/></Trigger>
  </ControlTemplate.Triggers>
</ControlTemplate>
'@
$script:wideButtonTemplate = [System.Windows.Markup.XamlReader]::Parse($wideButtonXaml)

function Get-Brush([string]$hex) {
  return $script:brushConverter.ConvertFromString($hex)
}

function Get-AlphaColor([string]$hex, [string]$alpha) {
  return '#' + $alpha + $hex.TrimStart('#')
}

function Limit-UiText([string]$text, [int]$max) {
  if ($null -eq $text) { return '' }
  $value = ([string]$text).Replace("`r", ' ').Replace("`n", ' ').Trim()
  if ($value.Length -le $max) { return $value }
  return $value.Substring(0, [Math]::Max(1, $max - 1)).TrimEnd() + '…'
}

function New-Text {
  param(
    [string]$Text = '',
    [double]$Size = 13,
    [string]$Weight = 'Normal',
    [string]$Color = '#EEF1F7'
  )
  $tb = New-Object System.Windows.Controls.TextBlock
  $tb.Text = $Text
  $tb.FontSize = $Size
  $tb.Foreground = Get-Brush $Color
  $tb.TextWrapping = [System.Windows.TextWrapping]::Wrap
  switch ($Weight) {
    'SemiBold' { $tb.FontWeight = [System.Windows.FontWeights]::SemiBold }
    'Bold' { $tb.FontWeight = [System.Windows.FontWeights]::Bold }
    default { $tb.FontWeight = [System.Windows.FontWeights]::Normal }
  }
  return $tb
}

function New-FlatButton {
  param(
    [string]$Text,
    [string]$Background,
    [string]$Foreground,
    [string]$Border = 'Transparent',
    [double]$FontSize = 12.5,
    [double]$PadX = 12
  )
  $button = New-Object System.Windows.Controls.Button
  $button.Content = $Text
  $button.Background = Get-Brush $Background
  $button.Foreground = Get-Brush $Foreground
  $button.BorderBrush = Get-Brush $Border
  if ($Border -eq 'Transparent') {
    $button.BorderThickness = [System.Windows.Thickness]::new(0)
  } else {
    $button.BorderThickness = [System.Windows.Thickness]::new(1)
  }
  $button.Padding = [System.Windows.Thickness]::new($PadX, 6, $PadX, 6)
  $button.MinHeight = 34
  $button.FontSize = $FontSize
  $button.FontWeight = [System.Windows.FontWeights]::SemiBold
  $button.Cursor = [System.Windows.Input.Cursors]::Hand
  $button.Template = $script:buttonTemplate
  $button.FocusVisualStyle = $null
  return $button
}

function Test-ButtonSource($source) {
  $node = $source
  for ($depth = 0; $depth -lt 12; $depth++) {
    if ($null -eq $node) { return $false }
    if ($node -is [System.Windows.Controls.Button]) { return $true }
    if (-not ($node -is [System.Windows.DependencyObject])) { return $false }
    try {
      $node = [System.Windows.Media.VisualTreeHelper]::GetParent($node)
    } catch {
      return $false
    }
  }
  return $false
}

function Update-WhaleFrame {
  if ($null -eq $script:ui -or $null -eq $script:ui.whaleStage -or $null -eq $script:whaleClock) { return }
  if (-not $script:showWhale) { return }
  $now = $script:whaleClock.Elapsed.TotalSeconds
  $delta = $now - $script:whaleAnimLast
  $script:whaleAnimLast = $now
  if ($delta -lt 0) { $delta = 0 }
  if ($delta -gt 0.12) { $delta = 0.12 }
  $energy = $script:whaleEnergy
  if ($energy -le 0) { $energy = 1.0 }
  $script:whaleAnimTime += $delta * $energy
  $t = $script:whaleAnimTime
  $tau = [Math]::PI * 2.0

  # Hovering or clicking makes her send up tiny bubbles and gives a shy little
  # wobble. The artwork already has its own soft blush, so no extra pink is laid
  # on top (two separate red patches looked like extra colour blocks).
  $tapNow = ($now -lt $script:whaleTapUntil)
  $hoverNow = [bool]$script:whaleHover -or $tapNow

  # Each progress phase gets a tiny, quiet body language of its own.
  $mode = [string]$script:whalePhase
  $tilt = 0.0
  $bob = 0.0
  $scale = 1.0
  $tapAge = $now - $script:whaleTapStart
  $doneAge = $now - $script:whaleDoneStart
  if ($mode -eq 'waiting') {
    $tilt = 2.8 + 0.9 * [Math]::Sin($t * $tau / 2.9)
    $bob = -0.85 + 0.85 * [Math]::Cos($t * $tau / 3.4)
    $age = $now - $script:whaleWaitStart
    if ($age -ge 0 -and $age -lt 0.95) {
      $p = $age / 0.95
      $envelope = [Math]::Sin([Math]::PI * $p)
      $bob -= 3.4 * $envelope
      $tilt += 1.4 * $envelope
      $scale += 0.008 * $envelope
    }
    # After a while, she slowly peeks a little higher and leans to the other
    # side, then settles back. The pause between peeks keeps it unobtrusive.
    if ($age -ge 4.0) {
      $peekCycle = ($age - 4.0) % 6.8
      if ($peekCycle -lt 2.4) {
        $peek = 0.5 * (1.0 - [Math]::Cos($tau * $peekCycle / 2.4))
        $tilt = $tilt * (1.0 - 2.0 * $peek)
        $bob -= 2.2 * $peek
        $scale += 0.006 * $peek
      }
    }
  } elseif ($mode -eq 'error') {
    $tilt = -0.55 + 0.35 * [Math]::Sin($t * $tau / 5.0)
    $bob = -0.35 + 0.35 * [Math]::Cos($t * $tau / 4.0)
  } else {
    $amp = 1.0
    if ($mode -eq 'done') { $amp = 1.25 }
    $tilt = 0.72 * $amp * [Math]::Sin($t * $tau / 4.7)
    $bob = -1.35 * $amp + 1.35 * $amp * [Math]::Cos($t * $tau / 3.05)
    $scale = 1.0 + 0.0045 * [Math]::Sin($t * $tau / 3.05 + 0.5)
  }
  # Finished: one restrained double-hop, then back to quiet breathing.
  if ($mode -eq 'done' -and $doneAge -ge 0 -and $doneAge -lt 0.78) {
    $hop = [Math]::Abs([Math]::Sin([Math]::PI * $doneAge / 0.39))
    $bob -= 2.9 * $hop
    $scale += 0.008 * $hop
  }
  if ($hoverNow) {
    $tilt += 0.85 * [Math]::Sin($t * $tau / 1.7)
    $scale += 0.003 * (0.5 + 0.5 * [Math]::Sin($t * $tau / 1.4))
  }
  # Click: a tiny squash-and-nod, no extra facial colour or blush patches.
  $scaleX = $scale
  $scaleY = $scale
  if ($tapAge -ge 0 -and $tapAge -lt 0.42) {
    $tapEnv = [Math]::Sin([Math]::PI * $tapAge / 0.42)
    $bob += 2.7 * $tapEnv
    $tilt -= 1.0 * $tapEnv
    $scaleX = $scale * (1.0 + 0.010 * $tapEnv)
    $scaleY = $scale * (1.0 - 0.022 * $tapEnv)
  }
  $script:ui.whaleTilt.Angle = $tilt
  $script:ui.whaleBob.Y = $bob
  $script:ui.whaleBreath.ScaleX = $scaleX
  $script:ui.whaleBreath.ScaleY = $scaleY

  # The tail tip peeking out behind the right edge sways on its own rhythm.
  $tailAngle = 2.2 * [Math]::Sin($t * $tau / 2.7 + 0.55)
  $tailY = 0.55 * [Math]::Sin($t * $tau / 3.05 + 0.5)
  if ($tapAge -ge 0 -and $tapAge -lt 0.46) {
    $tailEnv = [Math]::Sin([Math]::PI * $tapAge / 0.46)
    $tailAngle += 8.5 * [Math]::Sin($tau * $tapAge / 0.29) * $tailEnv
    $tailY -= 0.9 * $tailEnv
  }
  if ($mode -eq 'done' -and $doneAge -ge 0 -and $doneAge -lt 0.82) {
    $doneTailEnv = 1.0 - ($doneAge / 0.82)
    $tailAngle += 7.0 * [Math]::Sin($tau * $doneAge / 0.39) * $doneTailEnv
    $tailY -= 0.8 * [Math]::Abs([Math]::Sin([Math]::PI * $doneAge / 0.39))
  }
  $script:ui.whaleTailRotate.Angle = $tailAngle
  $script:ui.whaleTailBob.Y = $tailY

  if ($hoverNow -and $script:whaleHoverStart -gt -50.0) {
    $age = $now - $script:whaleHoverStart
    if ($age -lt 0) { $age = 0 }
    $p1 = ($age % 1.8) / 1.8
    $p2 = (($age + 0.6) % 2.2) / 2.2
    $script:ui.whaleTapBubbleA.Opacity = 0.86 * [Math]::Sin([Math]::PI * $p1)
    $script:ui.whaleTapBubbleAShift.Y = 2.6 - 16.2 * $p1
    $script:ui.whaleTapBubbleB.Opacity = 0.72 * [Math]::Sin([Math]::PI * $p2)
    $script:ui.whaleTapBubbleBShift.Y = 1.8 - 11.0 * $p2
  } else {
    $script:ui.whaleTapBubbleA.Opacity = 0.0
    $script:ui.whaleTapBubbleB.Opacity = 0.0
  }
}

function Get-StatusStyle([string]$phase) {
  switch ($phase) {
    'working' { return @{ Label = '正在做'; Color = '#7FAEFF'; Alpha = '26' } }
    'waiting' { return @{ Label = '等你一下'; Color = '#F1B85A'; Alpha = '26' } }
    'done' { return @{ Label = '完成啦'; Color = '#65D69A'; Alpha = '26' } }
    'error' { return @{ Label = '遇到问题'; Color = '#FF8080'; Alpha = '26' } }
    'paused' { return @{ Label = '先到这里'; Color = '#B8C0CF'; Alpha = '22' } }
    default { return @{ Label = '正在做'; Color = '#7FAEFF'; Alpha = '26' } }
  }
}

function Format-TokenCount($value) {
  $number = 0.0
  if (-not [double]::TryParse([string]$value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) { return '0' }
  if ($number -le 0) { return '0' }
  if ($number -ge 1000000) {
    return ([Math]::Round($number / 1000000, 2)).ToString('0.##', [Globalization.CultureInfo]::InvariantCulture) + 'M'
  }
  if ($number -ge 1000) {
    $thousands = $number / 1000
    if ($thousands -ge 100) {
      return ([Math]::Round($thousands)).ToString('0', [Globalization.CultureInfo]::InvariantCulture) + 'k'
    }
    return ([Math]::Round($thousands, 1)).ToString('0.#', [Globalization.CultureInfo]::InvariantCulture) + 'k'
  }
  return [string][Math]::Round($number)
}

function Format-Clock($value) {
  $number = 0.0
  if (-not [double]::TryParse([string]$value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$number)) { return '' }
  try {
    return ([DateTimeOffset]::FromUnixTimeMilliseconds([int64]$number).LocalDateTime).ToString('HH:mm')
  } catch {
    return ''
  }
}

function Get-UsageOutcomeLabel([string]$outcome) {
  switch ($outcome) {
    'completed' { return '完成' }
    'aborted' { return '中断' }
    'error' { return '出错' }
    'blocked' { return '受阻' }
    'max-tokens' { return '达到上限' }
    'interrupted' { return '中断' }
    'forked' { return '分叉' }
    default { return '结束' }
  }
}

function Join-UsageDetail($round) {
  $parts = New-Object System.Collections.Generic.List[string]
  $parts.Add('输入 ' + (Format-TokenCount $round.inputTokens))
  $parts.Add('输出 ' + (Format-TokenCount $round.outputTokens))
  if ([double]$round.cacheReadTokens -gt 0) { $parts.Add('缓存读 ' + (Format-TokenCount $round.cacheReadTokens)) }
  if ([double]$round.cacheWriteTokens -gt 0) { $parts.Add('缓存写 ' + (Format-TokenCount $round.cacheWriteTokens)) }
  if ([double]$round.reasoningTokens -gt 0) { $parts.Add('推理 ' + (Format-TokenCount $round.reasoningTokens)) }
  return ($parts -join ' · ')
}

$script:window = $null
$script:ui = $null
$script:offline = $false
$script:failures = 0
$script:collapsed = $false
$script:windowVisible = $false
$script:dragging = $false
$script:stopping = $false
$script:needsDefaultPosition = $true
$script:hasSavedPosition = $false
$script:sending = $false
$script:decisionSending = $false
$script:currentPermission = $null
$script:lastDecisions = @()
$script:lastPermissionId = ''
$script:decisionError = ''
$script:decisionErrorId = ''
$script:lastSeenVisible = $false
$script:lastSeenPhase = ''
$script:lastFeedKey = ''
$script:lastDiscussionKey = ''
$script:stateTask = $null
$script:discussTask = $null
$script:decisionTask = $null
$script:decisionTaskPermissionId = ''
$script:lastPollStartedAt = [DateTime]::MinValue
$script:lastStatusLabel = '正在做'
$script:lastStatusColor = '#7FAEFF'
$script:lastPillMessage = ''
$script:lastCollapsedText = ''
$script:lastCollapsedColor = '#F0F3F9'
$script:usageExpanded = $false
$script:usageOpen = $false
$script:lastUsageKey = ''
$script:lastSnapshot = $null
$script:usageNotice = ''
$script:balanceTask = $null
$script:windowWidthExpanded = 436.0
$script:windowWidthCollapsed = 368.0
$script:windowWidthExpandedNoWhale = 410.0
$script:windowWidthCollapsedNoWhale = 342.0
$script:showWhale = $true
$script:whaleLeftMargin = 14.0
$script:whaleRightMargin = 40.0
$script:whaleTopMargin = 134.0
$script:whaleBottomMargin = 14.0
$script:whaleCharWidth = 150.0
$script:whaleCharHeight = 132.4
$script:whaleCharRightMargin = 79.0
$script:whaleCharOverlap = 10.0
$script:whaleTailWidth = 32.1
$script:whaleTailHeight = 21.6
$script:whaleTailRightMargin = 14.0
$script:whaleTailTopExpanded = 112.0
$script:whaleTailTopCollapsed = 18.0
$script:whaleTimer = $null
$script:whaleClock = $null
$script:whaleAnimTime = 0.0
$script:whaleAnimLast = 0.0
$script:whaleEnergy = 1.0
$script:whalePhase = ''
$script:whaleWaitStart = -100.0
$script:whaleDoneStart = -100.0
$script:whaleHover = $false
$script:whaleHoverStart = -100.0
$script:whaleTapStart = -100.0
$script:whaleTapUntil = -100.0
$script:whaleAssetDir = Join-Path $PSScriptRoot 'assets'
$script:whaleAvailable = ((Test-Path -LiteralPath (Join-Path $script:whaleAssetDir 'whale-girl-peek.png')) -and (Test-Path -LiteralPath (Join-Path $script:whaleAssetDir 'whale-girl-tail.png')))

$script:httpState = New-Object System.Net.Http.HttpClient
$script:httpState.Timeout = [TimeSpan]::FromSeconds(2)
$script:httpAction = New-Object System.Net.Http.HttpClient
$script:httpAction.Timeout = [TimeSpan]::FromSeconds(8)

try {
  if (Test-Path -LiteralPath $script:prefsFile) {
    $saved = Get-Content -LiteralPath $script:prefsFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($null -ne $saved.collapsed) { $script:collapsed = ($saved.collapsed -eq $true) }
    if ($null -ne $saved.usageExpanded) { $script:usageExpanded = ($saved.usageExpanded -eq $true) }
    if ($null -ne $saved.showWhale) { $script:showWhale = ($saved.showWhale -eq $true) }
    if ($null -ne $saved.left -and $null -ne $saved.top) {
      $script:startLeft = [double]$saved.left
      $script:startTop = [double]$saved.top
      $savedLayout = 0
      if ($null -ne $saved.layoutVersion) {
        try { $savedLayout = [int]$saved.layoutVersion } catch { $savedLayout = 0 }
      }
      if ($savedLayout -lt 4) {
        $script:startTop -= (158.0 - 14.0)
      } elseif ($savedLayout -lt 5) {
        $script:startTop += (158.0 - $script:whaleTopMargin)
      }
      if ($savedLayout -lt 5) {
        try {
          $workArea = [System.Windows.SystemParameters]::WorkArea
          if ($script:startTop -lt ($workArea.Top + 2)) { $script:startTop = $workArea.Top + 2 }
          $maxLeft = $workArea.Right - $script:windowWidthExpanded - 2
          if ($script:startLeft -gt $maxLeft) { $script:startLeft = [Math]::Max($workArea.Left + 2, $maxLeft) }
        } catch {}
      }
      $vLeft = [System.Windows.SystemParameters]::VirtualScreenLeft
      $vTop = [System.Windows.SystemParameters]::VirtualScreenTop
      $vRight = $vLeft + [System.Windows.SystemParameters]::VirtualScreenWidth
      $vBottom = $vTop + [System.Windows.SystemParameters]::VirtualScreenHeight
      if ($script:startLeft -ge ($vLeft - 40) -and $script:startLeft -lt ($vRight - 120) -and $script:startTop -ge ($vTop - 40) -and $script:startTop -lt ($vBottom - 80)) {
        $script:hasSavedPosition = $true
        $script:needsDefaultPosition = $false
      }
    }
  }
} catch {}

if (-not $script:whaleAvailable) { $script:showWhale = $false }

function Save-OverlayPrefs {
  try {
    if ($null -eq $script:window) { return }
    $savedWhale = $true
    if ($script:whaleAvailable) { $savedWhale = [bool]$script:showWhale }
    $payload = @{
      left = [double]$script:window.Left
      top = [double]$script:window.Top
      collapsed = [bool]$script:collapsed
      usageExpanded = [bool]$script:usageExpanded
      showWhale = $savedWhale
      layoutVersion = 5
    } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($script:prefsFile, $payload, [Text.Encoding]::UTF8)
  } catch {}
}

function Set-Collapsed([bool]$value, [bool]$persist = $true) {
  $script:collapsed = $value
  if ($null -ne $script:ui) {
    if ($value) {
      $script:ui.expandedPanel.Visibility = [System.Windows.Visibility]::Collapsed
      $script:ui.collapsedPanel.Visibility = [System.Windows.Visibility]::Visible
      $newWidth = $script:windowWidthCollapsed
      if (-not $script:showWhale) { $newWidth = $script:windowWidthCollapsedNoWhale }
      $script:window.Width = $newWidth
    } else {
      $script:ui.expandedPanel.Visibility = [System.Windows.Visibility]::Visible
      $script:ui.collapsedPanel.Visibility = [System.Windows.Visibility]::Collapsed
      $newWidth = $script:windowWidthExpanded
      if (-not $script:showWhale) { $newWidth = $script:windowWidthExpandedNoWhale }
      $script:window.Width = $newWidth
    }
    if ($null -ne $script:ui.whaleTailImage -and $script:showWhale) {
      $tailOffset = $script:whaleTailTopExpanded
      if ($value) { $tailOffset = $script:whaleTailTopCollapsed }
      $script:ui.whaleTailImage.Margin = [System.Windows.Thickness]::new(0, ($script:whaleTopMargin + $tailOffset), $script:whaleTailRightMargin, 0)
    }
    try {
      $area = [System.Windows.SystemParameters]::WorkArea
      if (($script:window.Left + $script:window.Width) -gt ($area.Right - 4)) {
        $script:window.Left = [Math]::Max($area.Left + 4, $area.Right - $script:window.Width - 8)
      }
    } catch {}
  }
  if ($persist) { Save-OverlayPrefs }
}

function Set-DefaultPosition {
  try {
    $area = [System.Windows.SystemParameters]::WorkArea
    $defaultWidth = $script:windowWidthExpandedNoWhale
    if ($script:collapsed) { $defaultWidth = $script:windowWidthCollapsedNoWhale }
    if ($script:showWhale) {
      $defaultWidth = $script:windowWidthExpanded
      if ($script:collapsed) { $defaultWidth = $script:windowWidthCollapsed }
    }
    $script:window.Width = $defaultWidth
    $script:window.UpdateLayout()
    if ($script:showWhale) {
      $script:window.Left = [Math]::Max($area.Left + 8, $area.Right - $script:window.Width - 8)
      $script:window.Top = [Math]::Max($area.Top + 8, $area.Top + 8)
    } else {
      $script:window.Left = [Math]::Max($area.Left + 8, $area.Right - $script:window.Width - 18)
      $script:window.Top = [Math]::Max($area.Top + 24, $area.Top + 24)
    }
    $script:needsDefaultPosition = $false
    $script:hasSavedPosition = $true
  } catch {}
}

function Set-WhaleVisibility([bool]$visible, [bool]$persist = $true) {
  if ($visible -and -not $script:whaleAvailable) { return }
  $oldTopMargin = 14.0
  if ($script:showWhale) { $oldTopMargin = $script:whaleTopMargin }
  $script:showWhale = $visible
  $newTopMargin = 14.0
  $newRightMargin = 14.0
  if ($visible) {
    $newTopMargin = $script:whaleTopMargin
    $newRightMargin = $script:whaleRightMargin
  }
  if ($null -ne $script:window -and $null -ne $script:ui) {
    try {
      if ($null -ne $script:ui.rootBorder) {
        $script:ui.rootBorder.Margin = [System.Windows.Thickness]::new($script:whaleLeftMargin, $newTopMargin, $newRightMargin, $script:whaleBottomMargin)
      }
      $visibility = [System.Windows.Visibility]::Collapsed
      if ($visible) { $visibility = [System.Windows.Visibility]::Visible }
      if ($null -ne $script:ui.whaleStage) { $script:ui.whaleStage.Visibility = $visibility }
      if ($null -ne $script:ui.whaleTailImage) {
        $script:ui.whaleTailImage.Visibility = $visibility
        if ($visible) {
          $tailOffset = $script:whaleTailTopExpanded
          if ($script:collapsed) { $tailOffset = $script:whaleTailTopCollapsed }
          $script:ui.whaleTailImage.Margin = [System.Windows.Thickness]::new(0, ($script:whaleTopMargin + $tailOffset), $script:whaleTailRightMargin, 0)
        }
      }
      if (-not $visible) { $script:whaleHover = $false }
      $width = $script:windowWidthExpandedNoWhale
      if ($script:collapsed) { $width = $script:windowWidthCollapsedNoWhale }
      if ($visible) {
        $width = $script:windowWidthExpanded
        if ($script:collapsed) { $width = $script:windowWidthCollapsed }
      }
      $script:window.Width = $width
      $script:window.Top = $script:window.Top + ($oldTopMargin - $newTopMargin)
      $area = [System.Windows.SystemParameters]::WorkArea
      if ($script:window.Top -lt ($area.Top + 2)) { $script:window.Top = $area.Top + 2 }
      if (($script:window.Left + $script:window.Width) -gt ($area.Right - 2)) {
        $script:window.Left = [Math]::Max($area.Left + 2, $area.Right - $script:window.Width - 2)
      }
      if ($null -ne $script:ui.companionToggle) {
        if ($visible) {
          $script:ui.companionToggle.Content = '隐藏'
          $script:ui.companionToggle.ToolTip = '隐藏伴游'
        } else {
          $script:ui.companionToggle.Content = '显示'
          $script:ui.companionToggle.ToolTip = '显示伴游'
        }
      }
      $script:window.UpdateLayout()
    } catch {}
  }
  if ($persist) { Save-OverlayPrefs }
}

function Update-Interactions {
  if ($null -eq $script:ui) { return }
  $online = -not $script:offline
  $hasText = ($script:ui.inputBox.Text.Trim().Length -gt 0)
  $script:ui.inputBox.IsEnabled = $online
  $script:ui.sendBtn.IsEnabled = $online -and (-not $script:sending) -and $hasText
  $queued = $false
  if ($null -ne $script:currentPermission) {
    foreach ($item in $script:lastDecisions) {
      if ($item.permissionId -eq $script:currentPermission.id) { $queued = $true; break }
    }
  }
  $canDecision = $online -and ($null -ne $script:currentPermission) -and (-not $queued) -and (-not $script:decisionSending)
  $script:ui.allowBtn.IsEnabled = $canDecision
  $script:ui.rejectBtn.IsEnabled = $canDecision
}

function Set-Offline([bool]$value) {
  if ($script:offline -eq $value) { return }
  $script:offline = $value
  if ($null -ne $script:ui) {
    if ($value) {
      $script:ui.offlineBorder.Visibility = [System.Windows.Visibility]::Visible
      $script:ui.collapsedDot.Fill = Get-Brush '#F1B85A'
      $script:ui.collapsedStatus.Text = '连接中断'
      $script:ui.collapsedStatus.Foreground = Get-Brush '#F1B85A'
      $script:ui.collapsedMessage.Text = ' · 正在重连…'
    } else {
      $script:ui.offlineBorder.Visibility = [System.Windows.Visibility]::Collapsed
      $script:ui.collapsedDot.Fill = Get-Brush $script:lastStatusColor
      $script:ui.collapsedStatus.Text = $script:lastStatusLabel
      $script:ui.collapsedStatus.Foreground = Get-Brush $script:lastStatusColor
      $script:ui.collapsedMessage.Text = $script:lastCollapsedText
      $script:ui.collapsedMessage.Foreground = Get-Brush $script:lastCollapsedColor
    }
    Update-Interactions
  }
}

function Clamp-WindowToScreen {
  try {
    if (-not $script:windowVisible -or $null -eq $script:window) { return }
    $area = [System.Windows.SystemParameters]::WorkArea
    $width = [Math]::Min($script:window.ActualWidth, $area.Width - 8)
    $height = [Math]::Min($script:window.ActualHeight, $area.Height - 8)
    $maxLeft = [Math]::Max($area.Left + 4, $area.Right - $width - 4)
    $maxTop = [Math]::Max($area.Top + 4, $area.Bottom - $height - 4)
    if ($script:window.Left -gt $maxLeft) { $script:window.Left = $maxLeft }
    if ($script:window.Top -gt $maxTop) { $script:window.Top = $maxTop }
    if ($script:window.Left -lt ($area.Left - 40)) { $script:window.Left = $area.Left + 4 }
    if ($script:window.Top -lt ($area.Top - 40)) { $script:window.Top = $area.Top + 4 }
  } catch {}
}

function Build-Feed($Snapshot, [string]$message, [bool]$showActivity, [string]$activity, [string]$effectiveNext, [string]$color) {
  $panel = $script:ui.feedPanel
  $panel.Children.Clear()
  $historyItems = @($Snapshot.history)
  foreach ($item in $historyItems) {
    $old = New-Object System.Windows.Controls.Border
    $old.Background = Get-Brush '#16FFFFFF'
    $old.CornerRadius = [System.Windows.CornerRadius]::new(10)
    $old.Padding = [System.Windows.Thickness]::new(9, 6, 9, 6)
    $old.Margin = [System.Windows.Thickness]::new(0, 0, 0, 5)
    $oldText = New-Text ([string]$item.message) 12 'Normal' '#CDD4E0'
    $old.Child = $oldText
    [void]$panel.Children.Add($old)
  }

  $current = New-Object System.Windows.Controls.Border
  $current.Background = Get-Brush (Get-AlphaColor $color '17')
  $current.BorderBrush = Get-Brush (Get-AlphaColor $color '4C')
  $current.BorderThickness = [System.Windows.Thickness]::new(1)
  $current.CornerRadius = [System.Windows.CornerRadius]::new(12)
  $current.Padding = [System.Windows.Thickness]::new(10, 8, 10, 8)
  $stack = New-Object System.Windows.Controls.StackPanel
  $stack.Orientation = [System.Windows.Controls.Orientation]::Vertical
  [void]$stack.Children.Add((New-Text $message 13 'Normal' '#F5F7FB'))

  if ($showActivity) {
    $activityText = New-Text ('正在做：' + $activity) 11.5 'Normal' '#B4BED0'
    $activityText.Margin = [System.Windows.Thickness]::new(0, 6, 0, 0)
    [void]$stack.Children.Add($activityText)
  }

  if (-not [string]::IsNullOrWhiteSpace($effectiveNext)) {
    $nextBorder = New-Object System.Windows.Controls.Border
    $nextBorder.Background = Get-Brush (Get-AlphaColor $color '18')
    $nextBorder.CornerRadius = [System.Windows.CornerRadius]::new(8)
    $nextBorder.Padding = [System.Windows.Thickness]::new(7, 6, 7, 6)
    $nextBorder.Margin = [System.Windows.Thickness]::new(0, 7, 0, 0)
    $grid = New-Object System.Windows.Controls.Grid
    $c0 = New-Object System.Windows.Controls.ColumnDefinition
    $c0.Width = [System.Windows.GridLength]::Auto
    $c1 = New-Object System.Windows.Controls.ColumnDefinition
    $c1.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
    [void]$grid.ColumnDefinitions.Add($c0)
    [void]$grid.ColumnDefinitions.Add($c1)
    $label = New-Text '下一步' 11.5 'SemiBold' $color
    $label.Margin = [System.Windows.Thickness]::new(0, 0, 6, 0)
    [System.Windows.Controls.Grid]::SetColumn($label, 0)
    [void]$grid.Children.Add($label)
    $nextText = New-Text $effectiveNext 11.5 'Normal' '#EEF1F7'
    [System.Windows.Controls.Grid]::SetColumn($nextText, 1)
    [void]$grid.Children.Add($nextText)
    $nextBorder.Child = $grid
    [void]$stack.Children.Add($nextBorder)
  }

  $current.Child = $stack
  [void]$panel.Children.Add($current)
  try {
    $script:ui.feedScroller.UpdateLayout()
    $script:ui.feedScroller.ScrollToEnd()
  } catch {}
}

function Build-Discussion($Snapshot) {
  $panel = $script:ui.discussionPanel
  $panel.Children.Clear()
  $items = @($Snapshot.discussion)
  if ($items.Count -eq 0) {
    $script:ui.discussionScroller.Visibility = [System.Windows.Visibility]::Collapsed
    return
  }
  $script:ui.discussionScroller.Visibility = [System.Windows.Visibility]::Visible
  foreach ($item in $items) {
    $bubble = New-Object System.Windows.Controls.Border
    $bubble.CornerRadius = [System.Windows.CornerRadius]::new(10)
    $bubble.Padding = [System.Windows.Thickness]::new(8, 6, 8, 6)
    $bubble.Margin = [System.Windows.Thickness]::new(0, 0, 0, 5)
    $bubble.MaxWidth = 308
    if ($item.role -eq 'user') {
      $bubble.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
      $bubble.Background = Get-Brush '#2B78A9FF'
      $bubble.Child = New-Text ([string]$item.text) 12 'Normal' '#F4F7FC'
    } else {
      $bubble.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Left
      $bubble.Background = Get-Brush '#1FFFFFFF'
      $bubble.BorderBrush = Get-Brush '#30FFFFFF'
      $bubble.BorderThickness = [System.Windows.Thickness]::new(1)
      $bubble.Child = New-Text ([string]$item.text) 12 'Normal' '#E8EDF6'
    }
    [void]$panel.Children.Add($bubble)
  }
  try {
    $script:ui.discussionScroller.UpdateLayout()
    $script:ui.discussionScroller.ScrollToEnd()
  } catch {}
}

function Set-UsageExpanded([bool]$value) {
  if ($script:usageExpanded -eq $value) { return }
  $script:usageExpanded = $value
  if (-not $value) { $script:usageOpen = $false }
  Save-OverlayPrefs
  $script:lastUsageKey = ''
  if ($null -ne $script:lastSnapshot) { Update-UsageView $script:lastSnapshot }
}

function Build-UsagePanel($Snapshot) {
  if ($null -eq $script:ui -or $null -eq $script:ui.usagePanel) { return }
  $panel = $script:ui.usagePanel
  $panel.Children.Clear()
  $usage = $Snapshot.usage
  $balance = $Snapshot.balance
  $current = $null
  $rounds = @()
  if ($null -ne $usage) {
    if ($null -ne $usage.current) { $current = $usage.current }
    if ($null -ne $usage.rounds) { $rounds = @($usage.rounds) }
  }
  $shown = $null
  if ($null -ne $current) { $shown = $current } elseif ($rounds.Count -gt 0) { $shown = $rounds[0] }
  $balanceStatus = 'idle'
  $balanceLow = $false
  $wallets = @()
  if ($null -ne $balance) {
    $balanceStatus = [string]$balance.status
    $balanceLow = ($balance.low -eq $true)
    if ($null -ne $balance.wallets) { $wallets = @($balance.wallets) }
  }
  $balanceLoading = ($balanceStatus -eq 'loading') -or ($null -ne $script:balanceTask)

  $showLowHeader = $balanceLow -and (-not ($balanceStatus -eq 'signed-out' -or $balanceStatus -eq 'unavailable'))
  if (-not $script:usageExpanded) {
    # Default compact entry: one line that always shows the latest usage and balance.
    $script:ui.usageBorder.Padding = [System.Windows.Thickness]::new(10, 5, 10, 5)
    $compactWalletParts = @()
    foreach ($wallet in $wallets) {
      if ($null -ne $wallet.totalText) { $compactWalletParts += [string]$wallet.totalText }
    }
    $compactWalletText = $compactWalletParts -join ' / '
    $compactParts = @()
    if ($null -eq $shown) {
      $compactParts += '暂无用量'
    } else {
      $compactSteps = 0
      try { $compactSteps = [int]$shown.steps } catch {}
      if ($compactSteps -eq 0) {
        if ($null -ne $current) { $compactParts += '本轮统计中' } else { $compactParts += '暂无用量' }
      } elseif ($shown.hasUsage -ne $true) {
        $compactParts += '用量未返回'
      } else {
        $prefix = '上一轮'
        if ($null -ne $current) { $prefix = '本轮' }
        $compactParts += ($prefix + ' ' + (Format-TokenCount $shown.totalTokens))
      }
    }
    $walletBit = '余额待查询'
    if ($balanceStatus -eq 'loading') {
      if ($compactWalletParts.Count -gt 0) { $walletBit = '余额 ' + $compactWalletText + '（刷新中…）' } else { $walletBit = '余额查询中…' }
    } elseif ($balanceStatus -eq 'ready') {
      if ($compactWalletParts.Count -gt 0) { $walletBit = '余额 ' + $compactWalletText } else { $walletBit = '暂无钱包记录' }
    } elseif ($balanceStatus -eq 'failed') {
      if ($compactWalletParts.Count -gt 0) { $walletBit = '余额 ' + $compactWalletText + '（上次）' } else { $walletBit = '余额暂不可查' }
    } elseif ($balanceStatus -eq 'signed-out') {
      $walletBit = '余额不可查（未登录）'
    } elseif ($balanceStatus -eq 'unavailable') {
      $walletBit = '余额不可查'
    } elseif ($compactWalletParts.Count -gt 0) {
      $walletBit = '余额 ' + $compactWalletText
    }
    if ($walletBit.Length -gt 0) { $compactParts += $walletBit }
    if ($showLowHeader) { $compactParts += '偏低' }
    $compactSummary = $compactParts -join ' · '
    $compactColor = '#B4BED0'
    if ($showLowHeader) { $compactColor = '#FFC27A' }
    $compactButton = New-Object System.Windows.Controls.Button
    $compactButton.Template = $script:wideButtonTemplate
    $compactButton.Background = [System.Windows.Media.Brushes]::Transparent
    $compactButton.BorderThickness = [System.Windows.Thickness]::new(0)
    $compactButton.Padding = [System.Windows.Thickness]::new(0, 1, 0, 1)
    $compactButton.Cursor = [System.Windows.Input.Cursors]::Hand
    $compactButton.ToolTip = '点开查看本轮用量、最近记录和账号余额'
    $compactButton.HorizontalContentAlignment = [System.Windows.HorizontalAlignment]::Stretch
    $compactButton.Add_Click({ try { Set-UsageExpanded $true } catch {} })
    $compactGrid = New-Object System.Windows.Controls.Grid
    $cc0 = New-Object System.Windows.Controls.ColumnDefinition
    $cc0.Width = [System.Windows.GridLength]::Auto
    $cc1 = New-Object System.Windows.Controls.ColumnDefinition
    $cc1.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
    $cc2 = New-Object System.Windows.Controls.ColumnDefinition
    $cc2.Width = [System.Windows.GridLength]::Auto
    [void]$compactGrid.ColumnDefinitions.Add($cc0)
    [void]$compactGrid.ColumnDefinitions.Add($cc1)
    [void]$compactGrid.ColumnDefinitions.Add($cc2)
    $compactTitle = New-Text '用量与余额' 12 'SemiBold' '#DDE3EE'
    $compactTitle.TextWrapping = [System.Windows.TextWrapping]::NoWrap
    $compactTitle.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    [System.Windows.Controls.Grid]::SetColumn($compactTitle, 0)
    [void]$compactGrid.Children.Add($compactTitle)
    $compactValue = New-Text $compactSummary 11.5 'Normal' $compactColor
    $compactValue.TextWrapping = [System.Windows.TextWrapping]::NoWrap
    $compactValue.TextTrimming = [System.Windows.TextTrimming]::CharacterEllipsis
    $compactValue.TextAlignment = [System.Windows.TextAlignment]::Right
    $compactValue.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $compactValue.Margin = [System.Windows.Thickness]::new(8, 0, 6, 0)
    [System.Windows.Controls.Grid]::SetColumn($compactValue, 1)
    [void]$compactGrid.Children.Add($compactValue)
    $compactChevron = New-Text '›' 16 'Normal' '#B1BCCF'
    $compactChevron.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    [System.Windows.Controls.Grid]::SetColumn($compactChevron, 2)
    [void]$compactGrid.Children.Add($compactChevron)
    $compactButton.Content = $compactGrid
    [void]$panel.Children.Add($compactButton)
    return
  }
  $script:ui.usageBorder.Padding = [System.Windows.Thickness]::new(10, 8, 10, 8)

  # Header with refresh and history toggle.
  $head = New-Object System.Windows.Controls.Grid
  $c0 = New-Object System.Windows.Controls.ColumnDefinition
  $c0.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
  $c1 = New-Object System.Windows.Controls.ColumnDefinition
  $c1.Width = [System.Windows.GridLength]::Auto
  [void]$head.ColumnDefinitions.Add($c0)
  [void]$head.ColumnDefinitions.Add($c1)
  $title = New-Text '用量与余额' 12 'SemiBold' '#DDE3EE'
  $title.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  [System.Windows.Controls.Grid]::SetColumn($title, 0)
  [void]$head.Children.Add($title)
  $actions = New-Object System.Windows.Controls.StackPanel
  $actions.Orientation = [System.Windows.Controls.Orientation]::Horizontal
  $actions.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
  $actions.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $refreshLabel = '刷新'
  if ($balanceLoading) { $refreshLabel = '刷新中…' }
  $refreshBtn = New-FlatButton $refreshLabel '#22FFFFFF' '#E8EDF6' '#32FFFFFF' 11 7
  $refreshBtn.MinHeight = 24
  $refreshBtn.Padding = [System.Windows.Thickness]::new(8, 2, 8, 2)
  $refreshBtn.Margin = [System.Windows.Thickness]::new(0, 0, 4, 0)
  $refreshBtn.ToolTip = '重新查询 DSH 账号余额'
  $refreshBtn.IsEnabled = (-not $script:offline) -and (-not $balanceLoading)
  $refreshBtn.Add_Click({ try { Request-BalanceRefresh } catch {} })
  [void]$actions.Children.Add($refreshBtn)
  $recordLabel = '记录'
  if ($script:usageOpen) { $recordLabel = '收起记录' }
  $recordBtn = New-FlatButton $recordLabel '#22FFFFFF' '#DDE3EE' '#25FFFFFF' 11 7
  $recordBtn.MinHeight = 24
  $recordBtn.Padding = [System.Windows.Thickness]::new(8, 2, 8, 2)
  $recordBtn.ToolTip = '查看最近几轮的 token 消耗记录'
  $recordBtn.Add_Click({
    try {
      $script:usageOpen = -not $script:usageOpen
      $script:usageNotice = ''
      $script:lastUsageKey = ''
      if ($null -ne $script:lastSnapshot) { Update-UsageView $script:lastSnapshot }
    } catch {}
  })
  [void]$actions.Children.Add($recordBtn)
  $collapseBtn = New-FlatButton '收起' '#22FFFFFF' '#DDE3EE' '#25FFFFFF' 11 7
  $collapseBtn.MinHeight = 24
  $collapseBtn.Padding = [System.Windows.Thickness]::new(8, 2, 8, 2)
  $collapseBtn.Margin = [System.Windows.Thickness]::new(4, 0, 0, 0)
  $collapseBtn.ToolTip = '收起用量与余额，只保留一行摘要'
  $collapseBtn.Add_Click({ try { Set-UsageExpanded $false } catch {} })
  [void]$actions.Children.Add($collapseBtn)
  [System.Windows.Controls.Grid]::SetColumn($actions, 1)
  [void]$head.Children.Add($actions)
  [void]$panel.Children.Add($head)

  # Summary of the running or most recently completed round.
  $summary = New-Object System.Windows.Controls.StackPanel
  $summary.Orientation = [System.Windows.Controls.Orientation]::Horizontal
  $summary.Margin = [System.Windows.Thickness]::new(0, 6, 0, 0)
  if ($null -ne $current) {
    $tag = New-Text '本轮进行中' 11.5 'SemiBold' '#B4BED0'
    $tag.Margin = [System.Windows.Thickness]::new(0, 0, 7, 0)
    $tag.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    [void]$summary.Children.Add($tag)
  } elseif ($null -ne $shown) {
    $tag = New-Text '上一轮' 11.5 'SemiBold' '#B4BED0'
    $tag.Margin = [System.Windows.Thickness]::new(0, 0, 7, 0)
    $tag.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    [void]$summary.Children.Add($tag)
  }
  $mainText = '还没有用量记录'
  $mainSize = 12
  $mainWeight = 'Normal'
  $mainColor = '#B4BED0'
  if ($null -ne $shown) {
    $shownSteps = 0
    try { $shownSteps = [int]$shown.steps } catch {}
    $shownHasUsage = ($shown.hasUsage -eq $true)
    if ($shownSteps -eq 0) {
      if ($null -ne $current) { $mainText = '等待模型返回用量…' } else { $mainText = '这一轮没有调用模型' }
    } elseif (-not $shownHasUsage) {
      $mainText = '模型未返回本轮用量'
    } else {
      $mainText = (Format-TokenCount $shown.totalTokens) + ' tokens'
      $mainSize = 16.5
      $mainWeight = 'Bold'
      $mainColor = '#F4F7FC'
    }
  }
  $mainVal = New-Text $mainText $mainSize $mainWeight $mainColor
  $mainVal.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  [void]$summary.Children.Add($mainVal)
  [void]$panel.Children.Add($summary)

  if ($null -ne $shown -and ($shown.hasUsage -eq $true)) {
    $detail = New-Text (Join-UsageDetail $shown) 11.5 'Normal' '#B4BED0'
    $detail.Margin = [System.Windows.Thickness]::new(0, 4, 0, 0)
    [void]$panel.Children.Add($detail)
  }
  if ($null -ne $shown) {
    $missing = 0
    try { $missing = [int]$shown.missingSteps } catch {}
    if ($missing -gt 0) {
      $note = New-Text ($missing.ToString() + ' 步没有返回用量记录') 11 'Normal' '#9AA7BB'
      $note.Margin = [System.Windows.Thickness]::new(0, 4, 0, 0)
      [void]$panel.Children.Add($note)
    }
  }
  if ($null -ne $usage -and $null -ne $usage.cumulative) {
    $cum = $usage.cumulative
    $cumSteps = 0
    try { $cumSteps = [int]$cum.steps } catch {}
    if ($cumSteps -gt 0) {
      if ($cum.hasUsage -eq $true) { $cumText = '本会话累计 ' + (Format-TokenCount $cum.totalTokens) + ' tokens' }
      else { $cumText = '本会话累计 暂未返回用量' }
      $cumMissing = 0
      try { $cumMissing = [int]$cum.missingSteps } catch {}
      if ($cumMissing -gt 0) { $cumText += ' · ' + $cumMissing + ' 步未返回' }
      $cumBlock = New-Text $cumText 11 'Normal' '#9AA7BB'
      $cumBlock.Margin = [System.Windows.Thickness]::new(0, 4, 0, 0)
      [void]$panel.Children.Add($cumBlock)
    }
  }

  # Account wallet balance and low-balance warning.
  $walletParts = @()
  foreach ($wallet in $wallets) {
    $label = [string]$wallet.totalText
    $bonusValue = 0.0
    try { $bonusValue = [double]$wallet.bonus } catch {}
    if ($bonusValue -gt 0 -and -not [string]::IsNullOrWhiteSpace([string]$wallet.bonusText)) {
      $label += '（含赠送 ' + [string]$wallet.bonusText + '）'
    }
    $walletParts += $label
  }
  $walletText = $walletParts -join ' / '
  $balanceText = '余额待查询'
  if ($balanceStatus -eq 'loading') {
    if ($walletParts.Count -gt 0) { $balanceText = '余额 ' + $walletText + '（刷新中…）' } else { $balanceText = '余额查询中…' }
  } elseif ($balanceStatus -eq 'ready') {
    if ($walletParts.Count -gt 0) { $balanceText = '余额 ' + $walletText } else { $balanceText = '余额：暂无钱包记录' }
  } elseif ($balanceStatus -eq 'failed') {
    if ($walletParts.Count -gt 0) { $balanceText = '上次余额 ' + $walletText + '（刷新失败，稍后再试）' } else { $balanceText = '余额暂时查不到，稍后会自动重试' }
  } elseif ($balanceStatus -eq 'signed-out') {
    $balanceText = '余额暂不可查（登录 DSH 账号后可查）'
  } elseif ($balanceStatus -eq 'unavailable') {
    $balanceText = '余额暂不可查（账号查询服务暂不可用）'
  } elseif ($walletParts.Count -gt 0) {
    $balanceText = '余额 ' + $walletText
  }
  $showLow = $balanceLow -and (-not ($balanceStatus -eq 'signed-out' -or $balanceStatus -eq 'unavailable'))
  $balanceColor = '#B4BED0'
  if ($showLow) { $balanceColor = '#FFC27A' }
  $balanceRow = New-Object System.Windows.Controls.Grid
  $bc0 = New-Object System.Windows.Controls.ColumnDefinition
  $bc0.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
  $bc1 = New-Object System.Windows.Controls.ColumnDefinition
  $bc1.Width = [System.Windows.GridLength]::Auto
  [void]$balanceRow.ColumnDefinitions.Add($bc0)
  [void]$balanceRow.ColumnDefinitions.Add($bc1)
  $balanceBlock = New-Text $balanceText 11.5 'Normal' $balanceColor
  [System.Windows.Controls.Grid]::SetColumn($balanceBlock, 0)
  [void]$balanceRow.Children.Add($balanceBlock)
  if ($showLow) {
    $lowBlock = New-Text '余额偏低，记得充值' 11.5 'SemiBold' '#FFC27A'
    $lowBlock.TextWrapping = [System.Windows.TextWrapping]::NoWrap
    $lowBlock.Margin = [System.Windows.Thickness]::new(8, 0, 0, 0)
    $lowBlock.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    [System.Windows.Controls.Grid]::SetColumn($lowBlock, 1)
    [void]$balanceRow.Children.Add($lowBlock)
  }
  $balanceBorder = New-Object System.Windows.Controls.Border
  $balanceBorder.BorderBrush = Get-Brush '#24FFFFFF'
  $balanceBorder.BorderThickness = [System.Windows.Thickness]::new(0, 1, 0, 0)
  $balanceBorder.Padding = [System.Windows.Thickness]::new(0, 6, 0, 0)
  $balanceBorder.Margin = [System.Windows.Thickness]::new(0, 6, 0, 0)
  $balanceBorder.Child = $balanceRow
  [void]$panel.Children.Add($balanceBorder)

  if (-not [string]::IsNullOrWhiteSpace($script:usageNotice)) {
    $notice = New-Text $script:usageNotice 11 'Normal' '#FF8A8A'
    $notice.Margin = [System.Windows.Thickness]::new(0, 4, 0, 0)
    [void]$panel.Children.Add($notice)
  }

  if ($script:usageOpen) {
    $historyWrap = New-Object System.Windows.Controls.StackPanel
    $historyWrap.Orientation = [System.Windows.Controls.Orientation]::Vertical
    $historyWrap.Margin = [System.Windows.Thickness]::new(0, 7, 0, 0)
    $historySep = New-Object System.Windows.Controls.Border
    $historySep.Height = 1
    $historySep.Background = Get-Brush '#26FFFFFF'
    $historySep.Margin = [System.Windows.Thickness]::new(0, 0, 0, 6)
    [void]$historyWrap.Children.Add($historySep)
    if ($rounds.Count -eq 0) {
      $emptyHistory = New-Text '完成一轮后，这里会出现用量记录。' 11 'Normal' '#9AA7BB'
      [void]$historyWrap.Children.Add($emptyHistory)
    } else {
      $historyList = New-Object System.Windows.Controls.StackPanel
      $historyList.Orientation = [System.Windows.Controls.Orientation]::Vertical
      foreach ($round in $rounds) {
        $stamp = $round.endedAt
        try { if ($null -eq $stamp -or [double]$stamp -le 0) { $stamp = $round.startedAt } } catch { $stamp = $round.startedAt }
        $when = Format-Clock $stamp
        if ([string]::IsNullOrEmpty($when)) { $when = '--:--' }
        $outcome = Get-UsageOutcomeLabel ([string]$round.outcome)
        $rowBorder = New-Object System.Windows.Controls.Border
        $rowBorder.Background = Get-Brush '#16FFFFFF'
        $rowBorder.CornerRadius = [System.Windows.CornerRadius]::new(8)
        $rowBorder.Padding = [System.Windows.Thickness]::new(8, 5, 8, 5)
        $rowBorder.Margin = [System.Windows.Thickness]::new(0, 0, 0, 4)
        $rowStack = New-Object System.Windows.Controls.StackPanel
        $rowStack.Orientation = [System.Windows.Controls.Orientation]::Vertical
        $rowGrid = New-Object System.Windows.Controls.Grid
        $rc0 = New-Object System.Windows.Controls.ColumnDefinition
        $rc0.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
        $rc1 = New-Object System.Windows.Controls.ColumnDefinition
        $rc1.Width = [System.Windows.GridLength]::Auto
        [void]$rowGrid.ColumnDefinitions.Add($rc0)
        [void]$rowGrid.ColumnDefinitions.Add($rc1)
        $rowLeft = New-Text ($when + ' · ' + $outcome) 11.5 'SemiBold' '#E8EDF6'
        [System.Windows.Controls.Grid]::SetColumn($rowLeft, 0)
        [void]$rowGrid.Children.Add($rowLeft)
        $roundSteps = 0
        try { $roundSteps = [int]$round.steps } catch {}
        $rightText = '未返回用量'
        if ($roundSteps -eq 0) { $rightText = '没有模型用量' }
        elseif ($round.hasUsage -eq $true) { $rightText = '共 ' + (Format-TokenCount $round.totalTokens) + ' tokens' }
        $rowRight = New-Text $rightText 11 'Normal' '#B4BED0'
        $rowRight.TextWrapping = [System.Windows.TextWrapping]::NoWrap
        $rowRight.TextAlignment = [System.Windows.TextAlignment]::Right
        $rowRight.Margin = [System.Windows.Thickness]::new(6, 0, 0, 0)
        [System.Windows.Controls.Grid]::SetColumn($rowRight, 1)
        [void]$rowGrid.Children.Add($rowRight)
        [void]$rowStack.Children.Add($rowGrid)
        if ($round.hasUsage -eq $true) {
          $rowDetail = New-Text (Join-UsageDetail $round) 11 'Normal' '#B4BED0'
          $rowDetail.Margin = [System.Windows.Thickness]::new(0, 2, 0, 0)
          [void]$rowStack.Children.Add($rowDetail)
        }
        $rowBorder.Child = $rowStack
        [void]$historyList.Children.Add($rowBorder)
      }
      $historyScroller = New-Object System.Windows.Controls.ScrollViewer
      $historyScroller.MaxHeight = 132
      $historyScroller.VerticalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Auto
      $historyScroller.HorizontalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Disabled
      $historyScroller.CanContentScroll = $false
      $historyScroller.Content = $historyList
      [void]$historyWrap.Children.Add($historyScroller)
    }
    [void]$panel.Children.Add($historyWrap)
  }
}

function Update-UsageView($Snapshot) {
  if ($null -eq $Snapshot) { return }
  $script:lastSnapshot = $Snapshot
  if ($null -eq $script:ui -or $null -eq $script:ui.usagePanel) { return }
  $usageJson = ''
  $balanceJson = ''
  if ($null -ne $Snapshot.usage) {
    try { $usageJson = $Snapshot.usage | ConvertTo-Json -Depth 6 -Compress } catch {}
  }
  if ($null -ne $Snapshot.balance) {
    try { $balanceJson = $Snapshot.balance | ConvertTo-Json -Depth 6 -Compress } catch {}
  }
  $key = $usageJson + '|' + $balanceJson + '|' + ([string]$script:usageOpen) + '|' + $script:usageNotice
  if ($key -ne $script:lastUsageKey) {
    Build-UsagePanel $Snapshot
    $script:lastUsageKey = $key
  }
}

function Update-BubbleView($Snapshot) {
  $active = $Snapshot.active
  if ($null -eq $active) {
    $script:currentPermission = $null
    $script:lastSeenVisible = $false
    $script:lastSeenPhase = ''
    if ($script:windowVisible -and $null -ne $script:window) {
      try { $script:window.Hide() } catch {}
      $script:windowVisible = $false
    }
    if ($null -ne $script:whaleTimer) { try { $script:whaleTimer.Stop() } catch {} }
    return
  }

  $permissions = @($Snapshot.permissions)
  $perm = $null
  foreach ($item in $permissions) {
    if ($item.sessionId -eq $active.sessionId) { $perm = $item; break }
  }
  if ($null -eq $perm -and $permissions.Count -gt 0 -and [string]::IsNullOrEmpty([string]$active.sessionId)) {
    $perm = $permissions[0]
  }
  $showPermission = ($null -ne $perm)
  $rawPhase = [string]$active.phase
  $phase = $rawPhase
  if ($showPermission) { $phase = 'waiting' }

  $hostWaiting = ([string]$active.source -eq 'system:approval') -and ($rawPhase -eq 'waiting')
  $fresh = $showPermission -and (-not $hostWaiting)
  $message = [string]$active.message
  if ($fresh) { $message = '我需要你确认一下权限。' }

  $effectiveNext = ''
  if ($fresh) {
    if ($null -ne $perm) { $effectiveNext = '你点一下“允许一次”，我就接着做。' }
    else { $effectiveNext = '请在屏幕上的权限提示里确认。' }
  } elseif ($showPermission -and ($null -eq $perm)) {
    $effectiveNext = '请在屏幕上的权限提示里确认。'
  } else {
    $effectiveNext = [string]$active.next
  }

  $activity = [string]$active.activity
  $showActivity = ($phase -eq 'working') -and ($activity.Length -gt 0) -and ($activity -ne $message)
  $style = Get-StatusStyle $phase
  $color = [string]$style.Color

  $isNewWorking = ($phase -eq 'working') -and ((-not $script:lastSeenVisible) -or ($script:lastSeenPhase -in @('done', 'error', 'paused')))
  if ($isNewWorking -and $script:collapsed) { Set-Collapsed $false }
  $script:lastSeenVisible = $true
  $script:lastSeenPhase = $phase

  if ($null -ne $script:ui.whaleStage) {
    $previousWhalePhase = $script:whalePhase
    $script:whalePhase = $phase
    $script:whaleEnergy = 1.0
    if ($phase -eq 'working') { $script:whaleEnergy = 1.0 }
    elseif ($phase -eq 'waiting') {
      $script:whaleEnergy = 0.78
      if ($previousWhalePhase -ne 'waiting' -and $null -ne $script:whaleClock) {
        $script:whaleWaitStart = $script:whaleClock.Elapsed.TotalSeconds
      }
    } elseif ($phase -eq 'done') {
      $script:whaleEnergy = 1.22
      if ($previousWhalePhase -ne 'done' -and $null -ne $script:whaleClock) {
        $script:whaleDoneStart = $script:whaleClock.Elapsed.TotalSeconds
      }
    }
    elseif ($phase -eq 'error') { $script:whaleEnergy = 0.48 }
    if ($phase -eq 'error') {
      $script:ui.whaleStage.Opacity = 0.82
      $script:ui.whaleTailImage.Opacity = 0.82
    } else {
      $script:ui.whaleStage.Opacity = 1.0
      $script:ui.whaleTailImage.Opacity = 1.0
    }
  }
  $script:ui.statusDot.Fill = Get-Brush $color
  $script:ui.statusLabel.Text = [string]$style.Label
  $script:ui.statusLabel.Foreground = Get-Brush $color
  $script:ui.statusChip.Background = Get-Brush (Get-AlphaColor $color ([string]$style.Alpha))
  $script:ui.collapsedDot.Fill = Get-Brush $color
  $script:ui.collapsedStatus.Text = [string]$style.Label
  $script:ui.collapsedStatus.Foreground = Get-Brush $color
  $script:lastStatusLabel = [string]$style.Label
  $script:lastStatusColor = $color

  $displayText = $message
  if ($showActivity) { $displayText = $activity }
  $script:lastPillMessage = Limit-UiText (' · ' + $displayText) 72
  $lowBalance = ($null -ne $Snapshot.balance) -and ($Snapshot.balance.low -eq $true)
  $script:lastCollapsedText = $script:lastPillMessage
  $script:lastCollapsedColor = '#F0F3F9'
  if ($lowBalance) {
    $script:lastCollapsedText = ' · 余额偏低'
    $script:lastCollapsedColor = '#FFC27A'
  }
  if (-not $script:offline) {
    $script:ui.collapsedMessage.Text = $script:lastCollapsedText
    $script:ui.collapsedMessage.Foreground = Get-Brush $script:lastCollapsedColor
  }

  $historyItems = @($Snapshot.history)
  $lastHistorySeq = 0
  if ($historyItems.Count -gt 0) { $lastHistorySeq = $historyItems[$historyItems.Count - 1].seq }
  $feedKey = ([string]$active.seq) + '|' + $phase + '|' + $message + '|' + $activity + '|' + $effectiveNext + '|' + ([string]$historyItems.Count) + '|' + ([string]$lastHistorySeq)
  if ($feedKey -ne $script:lastFeedKey) {
    Build-Feed $Snapshot $message $showActivity $activity $effectiveNext $color
    $script:lastFeedKey = $feedKey
  }
  Update-UsageView $Snapshot

  $script:currentPermission = $perm
  if ($showPermission -and ($null -ne $perm)) {
    if ($script:lastPermissionId -ne [string]$perm.id) {
      $script:lastPermissionId = [string]$perm.id
      $script:decisionError = ''
      $script:decisionErrorId = ''
      $script:decisionSending = $false
    }
    $script:ui.permissionBorder.Visibility = [System.Windows.Visibility]::Visible
    $script:ui.permReason.Text = [string]$perm.message
    $script:lastDecisions = @($Snapshot.decisions)
    $queued = $false
    foreach ($decision in @($Snapshot.decisions)) {
      if ($decision.permissionId -eq $perm.id) { $queued = $true; break }
    }
    $feedback = ''
    if ($queued) {
      $feedback = '已送给 DSH 主窗口，马上处理…'
    } elseif ($null -ne $perm.notice -and ([string]$perm.notice).Length -gt 0) {
      $feedback = [string]$perm.notice
    } elseif ($script:decisionErrorId -eq [string]$perm.id -and $script:decisionError.Length -gt 0) {
      $feedback = $script:decisionError
    }
    if ($feedback.Length -gt 0) {
      $script:ui.permFeedback.Text = $feedback
      $script:ui.permFeedback.Visibility = [System.Windows.Visibility]::Visible
    } else {
      $script:ui.permFeedback.Visibility = [System.Windows.Visibility]::Collapsed
    }
  } else {
    $script:currentPermission = $null
    $script:lastDecisions = @($Snapshot.decisions)
    $script:ui.permissionBorder.Visibility = [System.Windows.Visibility]::Collapsed
  }

  $discussionItems = @($Snapshot.discussion)
  $lastDiscussionId = ''
  if ($discussionItems.Count -gt 0) { $lastDiscussionId = [string]$discussionItems[$discussionItems.Count - 1].id }
  $discussionKey = ([string]$discussionItems.Count) + '|' + $lastDiscussionId + '|' + ([string]$Snapshot.discussionPending)
  if ($discussionKey -ne $script:lastDiscussionKey) {
    Build-Discussion $Snapshot
    $script:lastDiscussionKey = $discussionKey
  }
  if ($Snapshot.discussionPending -eq $true) {
    $script:ui.discussionPending.Visibility = [System.Windows.Visibility]::Visible
  } else {
    $script:ui.discussionPending.Visibility = [System.Windows.Visibility]::Collapsed
  }

  if (-not $script:windowVisible) {
    try {
      $script:window.Show()
      $script:window.Topmost = $true
      $script:windowVisible = $true
      if ($null -ne $script:whaleTimer -and -not $script:whaleTimer.IsEnabled) {
        if ($null -ne $script:whaleClock) { $script:whaleAnimLast = $script:whaleClock.Elapsed.TotalSeconds }
        $script:whaleTimer.Start()
        try { Update-WhaleFrame } catch {}
      }
      if ($script:needsDefaultPosition) {
        Set-DefaultPosition
        Save-OverlayPrefs
      }
    } catch {}
  }
  Clamp-WindowToScreen
  Update-Interactions
}

function Complete-DiscussionTask {
  if ($null -eq $script:discussTask -or -not $script:discussTask.IsCompleted) { return }
  $task = $script:discussTask
  $script:discussTask = $null
  $script:sending = $false
  $script:ui.sendBtn.Content = '发给助手'
  try {
    if ($task.IsFaulted -or $task.IsCanceled) { throw [System.Exception]('发送超时了或网络没通，请稍后再试。') }
    $response = $task.Result
    $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    $parsed = $null
    try { $parsed = $text | ConvertFrom-Json } catch {}
    $ok = $response.IsSuccessStatusCode -and ($null -ne $parsed) -and ($parsed.ok -eq $true)
    if ($ok) {
      $script:ui.inputBox.Text = ''
      $script:ui.discussionPending.Visibility = [System.Windows.Visibility]::Visible
    } else {
      $err = '没发出去，请稍后再试。'
      if ($null -ne $parsed -and -not [string]::IsNullOrWhiteSpace([string]$parsed.error)) { $err = [string]$parsed.error }
      $script:ui.discussError.Text = $err
      $script:ui.discussError.Visibility = [System.Windows.Visibility]::Visible
    }
    try { $response.Dispose() } catch {}
  } catch {
    $script:ui.discussError.Text = '发送超时了或网络没通，请稍后再试。'
    $script:ui.discussError.Visibility = [System.Windows.Visibility]::Visible
  } finally {
    Update-Interactions
  }
}

function Send-Discussion {
  if ($script:sending -or $null -ne $script:discussTask) { return }
  $text = $script:ui.inputBox.Text.Trim()
  if ($text.Length -eq 0) { return }
  $script:sending = $true
  $script:ui.sendBtn.Content = '发送中…'
  $script:ui.discussError.Visibility = [System.Windows.Visibility]::Collapsed
  Update-Interactions
  try {
    $json = @{ text = $text } | ConvertTo-Json -Compress
    $content = New-Object System.Net.Http.StringContent -ArgumentList $json, ([Text.Encoding]::UTF8), 'application/json'
    $script:discussTask = $script:httpAction.PostAsync($script:discussUrl, $content)
  } catch {
    $script:sending = $false
    $script:ui.sendBtn.Content = '发给助手'
    $script:ui.discussError.Text = '没发出去，请稍后再试。'
    $script:ui.discussError.Visibility = [System.Windows.Visibility]::Visible
    Update-Interactions
  }
}

function Complete-DecisionTask {
  if ($null -eq $script:decisionTask -or -not $script:decisionTask.IsCompleted) { return }
  $task = $script:decisionTask
  $permId = $script:decisionTaskPermissionId
  $script:decisionTask = $null
  $script:decisionSending = $false
  try {
    if ($task.IsFaulted -or $task.IsCanceled) { throw [System.Exception]('刚才没点上，请再试一次。') }
    $response = $task.Result
    $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    $parsed = $null
    try { $parsed = $text | ConvertFrom-Json } catch {}
    $ok = $response.IsSuccessStatusCode -and ($null -ne $parsed) -and ($parsed.ok -eq $true)
    if (-not $ok) {
      $err = '刚才没点上，请再试一次。'
      if ($null -ne $parsed -and -not [string]::IsNullOrWhiteSpace([string]$parsed.error)) { $err = [string]$parsed.error }
      $script:decisionError = $err
      $script:decisionErrorId = $permId
      if ($null -ne $script:currentPermission -and [string]$script:currentPermission.id -eq $permId) {
        $script:ui.permFeedback.Text = $err
        $script:ui.permFeedback.Visibility = [System.Windows.Visibility]::Visible
      }
    } else {
      if ($null -ne $script:currentPermission -and [string]$script:currentPermission.id -eq $permId) {
        $script:ui.permFeedback.Text = '已送给 DSH 主窗口，马上处理…'
        $script:ui.permFeedback.Visibility = [System.Windows.Visibility]::Visible
      }
    }
    try { $response.Dispose() } catch {}
  } catch {
    $script:decisionError = '刚才没点上，请再试一次。'
    $script:decisionErrorId = $permId
    if ($null -ne $script:currentPermission -and [string]$script:currentPermission.id -eq $permId) {
      $script:ui.permFeedback.Text = $script:decisionError
      $script:ui.permFeedback.Visibility = [System.Windows.Visibility]::Visible
    }
  } finally {
    Update-Interactions
  }
}

function Send-Decision([string]$decision) {
  $perm = $script:currentPermission
  if ($null -eq $perm -or $script:decisionSending -or $null -ne $script:decisionTask) { return }
  $script:decisionSending = $true
  $script:decisionError = ''
  $script:decisionErrorId = ''
  $script:decisionTaskPermissionId = [string]$perm.id
  $script:ui.permFeedback.Text = '正在发送选择…'
  $script:ui.permFeedback.Visibility = [System.Windows.Visibility]::Visible
  Update-Interactions
  try {
    $json = @{ permissionId = [string]$perm.id; decision = $decision } | ConvertTo-Json -Compress
    $content = New-Object System.Net.Http.StringContent -ArgumentList $json, ([Text.Encoding]::UTF8), 'application/json'
    $script:decisionTask = $script:httpAction.PostAsync($script:decisionUrl, $content)
  } catch {
    $script:decisionSending = $false
    $script:decisionError = '刚才没点上，请再试一次。'
    $script:decisionErrorId = [string]$perm.id
    $script:ui.permFeedback.Text = $script:decisionError
    $script:ui.permFeedback.Visibility = [System.Windows.Visibility]::Visible
    Update-Interactions
  }
}

function Request-BalanceRefresh {
  if ($script:offline -or $null -ne $script:balanceTask) { return }
  $script:usageNotice = ''
  try {
    $content = New-Object System.Net.Http.StringContent -ArgumentList '{}', ([Text.Encoding]::UTF8), 'application/json'
    $script:balanceTask = $script:httpAction.PostAsync($script:balanceUrl, $content)
  } catch {
    $script:usageNotice = '余额刷新没发出去，请稍后再试。'
  }
  $script:lastUsageKey = ''
  if ($null -ne $script:lastSnapshot) { Update-UsageView $script:lastSnapshot }
}

function Complete-BalanceRefreshTask {
  if ($null -eq $script:balanceTask -or -not $script:balanceTask.IsCompleted) { return }
  $task = $script:balanceTask
  $script:balanceTask = $null
  $failed = $false
  try {
    if ($task.IsFaulted -or $task.IsCanceled) {
      $failed = $true
    } else {
      $response = $task.Result
      $text = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
      $parsed = $null
      try { $parsed = $text | ConvertFrom-Json } catch {}
      if (-not ($response.IsSuccessStatusCode -and $null -ne $parsed -and $parsed.ok -eq $true)) { $failed = $true }
      try { $response.Dispose() } catch {}
    }
  } catch {
    $failed = $true
  }
  if ($failed) { $script:usageNotice = '余额刷新没发出去，请稍后再试。' }
  $script:lastUsageKey = ''
  if ($null -ne $script:lastSnapshot) { Update-UsageView $script:lastSnapshot }
}

function Handle-StateFailure {
  $script:failures++
  if ($script:failures -ge 2 -and (-not $script:offline)) { Set-Offline $true }
  if ($script:failures -ge 24) { Stop-Overlay }
}

function Complete-StatePoll {
  $task = $script:stateTask
  if ($null -eq $task -or -not $task.IsCompleted) { return }
  if ($script:dragging) { return }
  $script:stateTask = $null
  if ($task.IsFaulted -or $task.IsCanceled) { Handle-StateFailure; return }
  try {
    $text = $task.Result
    $snapshot = $text | ConvertFrom-Json
    $script:failures = 0
    if ($script:offline) { Set-Offline $false }
    Update-BubbleView $snapshot
  } catch {
    Handle-StateFailure
  }
}

function Start-StatePoll {
  if ($script:stopping -or $script:dragging -or $null -ne $script:stateTask) { return }
  $now = Get-Date
  if (($now - $script:lastPollStartedAt).TotalMilliseconds -lt 350) { return }
  $script:lastPollStartedAt = $now
  try {
    $script:stateTask = $script:httpState.GetStringAsync($script:stateUrl)
  } catch {
    Handle-StateFailure
  }
}

function Invoke-OverlayTick {
  if ($script:stopping) { return }
  if ($script:dragging) { return }
  try { Complete-DiscussionTask } catch {}
  try { Complete-DecisionTask } catch {}
  try { Complete-BalanceRefreshTask } catch {}
  try { Complete-StatePoll } catch {}
  try { Start-StatePoll } catch {}
}

function Stop-Overlay {
  if ($script:stopping) { return }
  $script:stopping = $true
  try {
    if ($script:windowVisible -and $null -ne $script:window) {
      $script:window.Close()
    } else {
      [System.Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvokeShutdown([System.Windows.Threading.DispatcherPriority]::Normal)
    }
  } catch {
    try { [System.Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvokeShutdown([System.Windows.Threading.DispatcherPriority]::Normal) } catch {}
  }
}

# ---------------------------------------------------------------------------
# Build the window and controls.
# ---------------------------------------------------------------------------
$script:window = New-Object System.Windows.Window
$window = $script:window
$window.Title = '电脑操作进度气泡'
$window.WindowStyle = [System.Windows.WindowStyle]::None
$window.AllowsTransparency = $true
$window.Background = [System.Windows.Media.Brushes]::Transparent
$window.ShowInTaskbar = $false
$window.Topmost = $true
$window.ResizeMode = [System.Windows.ResizeMode]::NoResize
$window.SizeToContent = [System.Windows.SizeToContent]::Height
$initialWindowWidth = $script:windowWidthExpandedNoWhale
if ($script:showWhale) { $initialWindowWidth = $script:windowWidthExpanded }
$window.Width = $initialWindowWidth
$window.MaxHeight = [Math]::Max(280, [System.Windows.SystemParameters]::WorkArea.Height - 18)
$window.Left = 100
$window.Top = 100
$window.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei UI, Segoe UI')
$window.ShowActivated = $false
if ($script:hasSavedPosition) {
  $window.Left = $script:startLeft
  $window.Top = $script:startTop
}

$rootBorder = New-Object System.Windows.Controls.Border
$initialTopMargin = 14.0
$initialRightMargin = 14.0
if ($script:showWhale) {
  $initialTopMargin = $script:whaleTopMargin
  $initialRightMargin = $script:whaleRightMargin
}
$rootBorder.Margin = [System.Windows.Thickness]::new($script:whaleLeftMargin, $initialTopMargin, $initialRightMargin, $script:whaleBottomMargin)
$rootBorder.VerticalAlignment = [System.Windows.VerticalAlignment]::Top
$rootBorder.Background = Get-Brush '#F51B202A'
$rootBorder.BorderBrush = Get-Brush '#3DFFFFFF'
$rootBorder.BorderThickness = [System.Windows.Thickness]::new(1)
$rootBorder.CornerRadius = [System.Windows.CornerRadius]::new(18)
$shadow = New-Object System.Windows.Media.Effects.DropShadowEffect
$shadow.BlurRadius = 26
$shadow.ShadowDepth = 5
$shadow.Opacity = 0.46
$shadow.Color = [System.Windows.Media.Colors]::Black
$rootBorder.Effect = $shadow

$windowContent = New-Object System.Windows.Controls.Grid
[void]$windowContent.Children.Add($rootBorder)
$window.Content = $windowContent

$rootPanel = New-Object System.Windows.Controls.StackPanel
$rootPanel.Orientation = [System.Windows.Controls.Orientation]::Vertical
$rootBorder.Child = $rootPanel

$expanded = New-Object System.Windows.Controls.StackPanel
$expanded.Orientation = [System.Windows.Controls.Orientation]::Vertical
[void]$rootPanel.Children.Add($expanded)

# Header with native DragMove for a smooth, immediate window drag.
$header = New-Object System.Windows.Controls.Border
$header.Background = [System.Windows.Media.Brushes]::Transparent
$header.Padding = [System.Windows.Thickness]::new(10, 9, 8, 8)
$header.Cursor = [System.Windows.Input.Cursors]::SizeAll
$header.ToolTip = '按住这里拖动气泡'
$header.Add_MouseLeftButtonDown({
  param($sender, $eventArgs)
  try {
    if (Test-ButtonSource $eventArgs.OriginalSource) { return }
    $script:dragging = $true
    try { $script:window.DragMove() } catch {}
  } finally {
    $script:dragging = $false
    Save-OverlayPrefs
  }
})
[void]$expanded.Children.Add($header)

$headerGrid = New-Object System.Windows.Controls.Grid
$header.Child = $headerGrid
foreach ($width in @('16', '36', 'Auto', 'Auto', '*', 'Auto', '32', '32')) {
  $col = New-Object System.Windows.Controls.ColumnDefinition
  if ($width -eq '*') { $col.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star) }
  elseif ($width -eq 'Auto') { $col.Width = [System.Windows.GridLength]::Auto }
  else { $col.Width = [System.Windows.GridLength]::new([double]$width) }
  [void]$headerGrid.ColumnDefinitions.Add($col)
}

$grip = New-Text '⠿' 13 'SemiBold' '#8D99AC'
$grip.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$grip.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
[System.Windows.Controls.Grid]::SetColumn($grip, 0)
[void]$headerGrid.Children.Add($grip)

$logo = New-Object System.Windows.Controls.Border
$logo.Width = 30
$logo.Height = 30
$logo.CornerRadius = [System.Windows.CornerRadius]::new(10)
$logo.Background = Get-Brush '#2C63A0FF'
$logo.Margin = [System.Windows.Thickness]::new(2, 0, 6, 0)
$logo.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$logoText = New-Text '…' 18 'Bold' '#C8DCFF'
$logoText.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
$logoText.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$logoText.Margin = [System.Windows.Thickness]::new(0, 0, 0, 5)
$logoText.TextWrapping = [System.Windows.TextWrapping]::NoWrap
$logo.Child = $logoText
[System.Windows.Controls.Grid]::SetColumn($logo, 1)
[void]$headerGrid.Children.Add($logo)

$title = New-Text '操作进度' 14 'SemiBold' '#F4F6FB'
$title.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
[System.Windows.Controls.Grid]::SetColumn($title, 2)
[void]$headerGrid.Children.Add($title)

$statusChip = New-Object System.Windows.Controls.Border
$statusChip.CornerRadius = [System.Windows.CornerRadius]::new(12)
$statusChip.Padding = [System.Windows.Thickness]::new(8, 3, 8, 3)
$statusChip.Margin = [System.Windows.Thickness]::new(8, 0, 0, 0)
$statusChip.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$statusStack = New-Object System.Windows.Controls.StackPanel
$statusStack.Orientation = [System.Windows.Controls.Orientation]::Horizontal
$statusStack.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$statusDot = New-Object System.Windows.Shapes.Ellipse
$statusDot.Width = 6
$statusDot.Height = 6
$statusDot.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$statusDot.Margin = [System.Windows.Thickness]::new(0, 0, 5, 0)
$statusLabel = New-Text '正在做' 11.5 'SemiBold' '#7FAEFF'
$statusLabel.TextWrapping = [System.Windows.TextWrapping]::NoWrap
[void]$statusStack.Children.Add($statusDot)
[void]$statusStack.Children.Add($statusLabel)
$statusChip.Child = $statusStack
[System.Windows.Controls.Grid]::SetColumn($statusChip, 3)
[void]$headerGrid.Children.Add($statusChip)

$companionToggle = New-FlatButton '隐藏' '#14FFFFFF' '#C9D6E8' '#26FFFFFF' 11 8
$companionToggle.MinHeight = 26
$companionToggle.Height = 26
$companionToggle.Padding = [System.Windows.Thickness]::new(8, 2, 8, 2)
$companionToggle.Margin = [System.Windows.Thickness]::new(0, 0, 2, 0)
$companionToggle.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$companionToggle.ToolTip = '隐藏伴游'
if (-not $script:showWhale) {
  $companionToggle.Content = '显示'
  $companionToggle.ToolTip = '显示伴游'
}
if (-not $script:whaleAvailable) { $companionToggle.Visibility = [System.Windows.Visibility]::Collapsed }
$companionToggle.Add_Click({ try { Set-WhaleVisibility (-not $script:showWhale) $true } catch {} })
[System.Windows.Controls.Grid]::SetColumn($companionToggle, 5)
[void]$headerGrid.Children.Add($companionToggle)

$resetButton = New-FlatButton '↺' 'Transparent' '#B1BCCF' 'Transparent' 16 5
$resetButton.MinHeight = 30
$resetButton.Height = 30
$resetButton.Width = 30
$resetButton.Padding = [System.Windows.Thickness]::new(0)
$resetButton.Margin = [System.Windows.Thickness]::new(2, 0, 0, 0)
$resetButton.ToolTip = '回到默认位置'
$resetButton.Add_Click({ try { Set-DefaultPosition; Save-OverlayPrefs } catch {} })
[System.Windows.Controls.Grid]::SetColumn($resetButton, 6)
[void]$headerGrid.Children.Add($resetButton)

$collapseButton = New-FlatButton '−' 'Transparent' '#B1BCCF' 'Transparent' 18 5
$collapseButton.MinHeight = 30
$collapseButton.Height = 30
$collapseButton.Width = 30
$collapseButton.Padding = [System.Windows.Thickness]::new(0)
$collapseButton.ToolTip = '收起气泡'
$collapseButton.Add_Click({ try { Set-Collapsed $true } catch {} })
[System.Windows.Controls.Grid]::SetColumn($collapseButton, 7)
[void]$headerGrid.Children.Add($collapseButton)

$offlineBorder = New-Object System.Windows.Controls.Border
$offlineBorder.Background = Get-Brush '#18F1B85A'
$offlineBorder.BorderBrush = Get-Brush '#55F1B85A'
$offlineBorder.BorderThickness = [System.Windows.Thickness]::new(1)
$offlineBorder.CornerRadius = [System.Windows.CornerRadius]::new(9)
$offlineBorder.Padding = [System.Windows.Thickness]::new(9, 5, 9, 5)
$offlineBorder.Margin = [System.Windows.Thickness]::new(12, 0, 12, 8)
$offlineBorder.Visibility = [System.Windows.Visibility]::Collapsed
$offlineBorder.Child = New-Text '连接中断，正在重连…' 12 'Normal' '#F1B85A'
[void]$expanded.Children.Add($offlineBorder)

$body = New-Object System.Windows.Controls.StackPanel
$body.Orientation = [System.Windows.Controls.Orientation]::Vertical
$body.Margin = [System.Windows.Thickness]::new(12, 0, 12, 12)
$bodyScroller = New-Object System.Windows.Controls.ScrollViewer
$bodyScroller.VerticalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Auto
$bodyScroller.HorizontalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Disabled
$bodyScroller.CanContentScroll = $false
$bodyScroller.MaxHeight = [Math]::Max(170, [System.Windows.SystemParameters]::WorkArea.Height - 155)
$bodyScroller.Content = $body
[void]$expanded.Children.Add($bodyScroller)

# Permission card.
$permissionBorder = New-Object System.Windows.Controls.Border
$permissionBorder.Background = Get-Brush '#20F1B85A'
$permissionBorder.BorderBrush = Get-Brush '#66F1B85A'
$permissionBorder.BorderThickness = [System.Windows.Thickness]::new(1)
$permissionBorder.CornerRadius = [System.Windows.CornerRadius]::new(12)
$permissionBorder.Padding = [System.Windows.Thickness]::new(10, 9, 10, 9)
$permissionBorder.Margin = [System.Windows.Thickness]::new(0, 0, 0, 9)
$permissionBorder.Visibility = [System.Windows.Visibility]::Collapsed
$permissionStack = New-Object System.Windows.Controls.StackPanel
$permissionStack.Orientation = [System.Windows.Controls.Orientation]::Vertical
$permissionHead = New-Text '需要你确认一下' 12 'SemiBold' '#F1B85A'
[void]$permissionStack.Children.Add($permissionHead)
$permReason = New-Text '' 12.5 'Normal' '#F1F4FA'
$permReason.Margin = [System.Windows.Thickness]::new(0, 6, 0, 0)
[void]$permissionStack.Children.Add($permReason)
$permissionActions = New-Object System.Windows.Controls.StackPanel
$permissionActions.Orientation = [System.Windows.Controls.Orientation]::Horizontal
$permissionActions.Margin = [System.Windows.Thickness]::new(0, 10, 0, 0)
$allowButton = New-FlatButton '允许一次' '#EEF2FA' '#161B24' 'Transparent' 12.5 18
$allowButton.MinWidth = 112
$allowButton.Margin = [System.Windows.Thickness]::new(0, 0, 8, 0)
$allowButton.Add_Click({ try { Send-Decision 'allowed-once' } catch {} })
$rejectButton = New-FlatButton '拒绝这次操作' '#2A303D' '#E9EDF6' '#55FFFFFF' 12.5 12
$rejectButton.Add_Click({ try { Send-Decision 'rejected' } catch {} })
[void]$permissionActions.Children.Add($allowButton)
[void]$permissionActions.Children.Add($rejectButton)
[void]$permissionStack.Children.Add($permissionActions)
$permNote = New-Text '只会允许这一次，不会替你记住。和屏幕上的审批提示是同一个确认。' 11.5 'Normal' '#B1BCCF'
$permNote.Margin = [System.Windows.Thickness]::new(0, 8, 0, 0)
[void]$permissionStack.Children.Add($permNote)
$permFeedback = New-Text '' 11.5 'Normal' '#F1B85A'
$permFeedback.Margin = [System.Windows.Thickness]::new(0, 5, 0, 0)
$permFeedback.Visibility = [System.Windows.Visibility]::Collapsed
[void]$permissionStack.Children.Add($permFeedback)
$permissionBorder.Child = $permissionStack
[void]$body.Children.Add($permissionBorder)

# Progress bubbles and history.
$feedScroller = New-Object System.Windows.Controls.ScrollViewer
$feedScroller.MaxHeight = 300
$feedScroller.VerticalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Auto
$feedScroller.HorizontalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Disabled
$feedScroller.CanContentScroll = $false
$feedPanel = New-Object System.Windows.Controls.StackPanel
$feedPanel.Orientation = [System.Windows.Controls.Orientation]::Vertical
$feedScroller.Content = $feedPanel
[void]$body.Children.Add($feedScroller)

# Usage and account balance section.
$usageBorder = New-Object System.Windows.Controls.Border
$usageBorder.Background = Get-Brush '#16FFFFFF'
$usageBorder.BorderBrush = Get-Brush '#30FFFFFF'
$usageBorder.BorderThickness = [System.Windows.Thickness]::new(1)
$usageBorder.CornerRadius = [System.Windows.CornerRadius]::new(12)
$usageBorder.Padding = [System.Windows.Thickness]::new(10, 8, 10, 8)
$usageBorder.Margin = [System.Windows.Thickness]::new(0, 9, 0, 0)
$usagePanel = New-Object System.Windows.Controls.StackPanel
$usagePanel.Orientation = [System.Windows.Controls.Orientation]::Vertical
$usageBorder.Child = $usagePanel
[void]$body.Children.Add($usageBorder)

# Discussion section.
$discussionSeparator = New-Object System.Windows.Controls.Border
$discussionSeparator.Height = 1
$discussionSeparator.Background = Get-Brush '#26FFFFFF'
$discussionSeparator.Margin = [System.Windows.Thickness]::new(0, 9, 0, 8)
[void]$body.Children.Add($discussionSeparator)

$discussionBox = New-Object System.Windows.Controls.StackPanel
$discussionBox.Orientation = [System.Windows.Controls.Orientation]::Vertical
[void]$body.Children.Add($discussionBox)

$discussionHeadGrid = New-Object System.Windows.Controls.Grid
$discCol0 = New-Object System.Windows.Controls.ColumnDefinition
$discCol0.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
$discCol1 = New-Object System.Windows.Controls.ColumnDefinition
$discCol1.Width = [System.Windows.GridLength]::Auto
[void]$discussionHeadGrid.ColumnDefinitions.Add($discCol0)
[void]$discussionHeadGrid.ColumnDefinitions.Add($discCol1)
$discussionTitle = New-Text '讨论 · 想改哪里？' 12 'SemiBold' '#DDE3EE'
[System.Windows.Controls.Grid]::SetColumn($discussionTitle, 0)
[void]$discussionHeadGrid.Children.Add($discussionTitle)
$discussionPending = New-Text '已发给助手，等它回应…' 11 'Normal' '#F1B85A'
$discussionPending.TextWrapping = [System.Windows.TextWrapping]::NoWrap
$discussionPending.Visibility = [System.Windows.Visibility]::Collapsed
[System.Windows.Controls.Grid]::SetColumn($discussionPending, 1)
[void]$discussionHeadGrid.Children.Add($discussionPending)
[void]$discussionBox.Children.Add($discussionHeadGrid)

$discussionScroller = New-Object System.Windows.Controls.ScrollViewer
$discussionScroller.MaxHeight = 150
$discussionScroller.Margin = [System.Windows.Thickness]::new(0, 7, 0, 0)
$discussionScroller.VerticalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Auto
$discussionScroller.HorizontalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Disabled
$discussionScroller.Visibility = [System.Windows.Visibility]::Collapsed
$discussionPanel = New-Object System.Windows.Controls.StackPanel
$discussionPanel.Orientation = [System.Windows.Controls.Orientation]::Vertical
$discussionScroller.Content = $discussionPanel
[void]$discussionBox.Children.Add($discussionScroller)

$inputGrid = New-Object System.Windows.Controls.Grid
$inputGrid.Margin = [System.Windows.Thickness]::new(0, 7, 0, 0)
$inputCol0 = New-Object System.Windows.Controls.ColumnDefinition
$inputCol0.Width = [System.Windows.GridLength]::new(1, [System.Windows.GridUnitType]::Star)
$inputCol1 = New-Object System.Windows.Controls.ColumnDefinition
$inputCol1.Width = [System.Windows.GridLength]::Auto
[void]$inputGrid.ColumnDefinitions.Add($inputCol0)
[void]$inputGrid.ColumnDefinitions.Add($inputCol1)

$inputBorder = New-Object System.Windows.Controls.Border
$inputBorder.Background = Get-Brush '#301B202A'
$inputBorder.BorderBrush = Get-Brush '#42FFFFFF'
$inputBorder.BorderThickness = [System.Windows.Thickness]::new(1)
$inputBorder.CornerRadius = [System.Windows.CornerRadius]::new(9)
$inputBorder.MinHeight = 36
$inputBorder.ToolTip = '按 Ctrl+Enter 也可以发送'
$inputStack = New-Object System.Windows.Controls.Grid
$inputBorder.Child = $inputStack
$inputBox = New-Object System.Windows.Controls.TextBox
$inputBox.Background = [System.Windows.Media.Brushes]::Transparent
$inputBox.Foreground = Get-Brush '#F1F4FA'
$inputBox.CaretBrush = Get-Brush '#F1F4FA'
$inputBox.BorderThickness = [System.Windows.Thickness]::new(0)
$inputBox.Padding = [System.Windows.Thickness]::new(8, 6, 8, 6)
$inputBox.FontSize = 12.5
$inputBox.MinHeight = 34
$inputBox.MaxHeight = 98
$inputBox.MaxLength = 600
$inputBox.TextWrapping = [System.Windows.TextWrapping]::Wrap
$inputBox.AcceptsReturn = $true
$inputBox.VerticalScrollBarVisibility = [System.Windows.Controls.ScrollBarVisibility]::Auto
$placeholder = New-Text '想怎么改？直接写给助手…' 12.5 'Normal' '#8793A8'
$placeholder.Margin = [System.Windows.Thickness]::new(9, 7, 9, 0)
$placeholder.IsHitTestVisible = $false
$placeholder.TextWrapping = [System.Windows.TextWrapping]::NoWrap
[void]$inputStack.Children.Add($inputBox)
[void]$inputStack.Children.Add($placeholder)
$inputBox.Add_TextChanged({
  try {
    if ($script:ui.inputBox.Text.Length -eq 0) {
      $script:ui.placeholder.Visibility = [System.Windows.Visibility]::Visible
    } else {
      $script:ui.placeholder.Visibility = [System.Windows.Visibility]::Collapsed
    }
    if ($script:ui.discussError.Visibility -eq [System.Windows.Visibility]::Visible) {
      $script:ui.discussError.Visibility = [System.Windows.Visibility]::Collapsed
    }
    Update-Interactions
  } catch {}
})
$inputBox.Add_PreviewKeyDown({
  param($sender, $eventArgs)
  try {
    if ($eventArgs.Key -eq [System.Windows.Input.Key]::Enter -and (($eventArgs.KeyboardDevice.Modifiers -band [System.Windows.Input.ModifierKeys]::Control) -ne 0)) {
      $eventArgs.Handled = $true
      Send-Discussion
    }
  } catch {}
})
[System.Windows.Controls.Grid]::SetColumn($inputBorder, 0)
[void]$inputGrid.Children.Add($inputBorder)

$sendButton = New-FlatButton '发给助手' '#4C78F0' '#FFFFFF' 'Transparent' 12.5 12
$sendButton.MinHeight = 36
$sendButton.Margin = [System.Windows.Thickness]::new(7, 0, 0, 0)
$sendButton.VerticalAlignment = [System.Windows.VerticalAlignment]::Bottom
$sendButton.Add_Click({ try { Send-Discussion } catch {} })
[System.Windows.Controls.Grid]::SetColumn($sendButton, 1)
[void]$inputGrid.Children.Add($sendButton)
[void]$discussionBox.Children.Add($inputGrid)

$discussError = New-Text '' 11.5 'Normal' '#FF8A8A'
$discussError.Margin = [System.Windows.Thickness]::new(0, 5, 0, 0)
$discussError.Visibility = [System.Windows.Visibility]::Collapsed
[void]$discussionBox.Children.Add($discussError)

# Collapsed pill.
$collapsedPanel = New-Object System.Windows.Controls.Border
$collapsedPanel.Background = [System.Windows.Media.Brushes]::Transparent
$collapsedPanel.Padding = [System.Windows.Thickness]::new(11, 9, 12, 9)
$collapsedPanel.Cursor = [System.Windows.Input.Cursors]::Hand
$collapsedPanel.Visibility = [System.Windows.Visibility]::Collapsed
$collapsedPanel.Add_MouseLeftButtonUp({ try { Set-Collapsed $false } catch {} })
[void]$rootPanel.Children.Add($collapsedPanel)
$collapsedStack = New-Object System.Windows.Controls.StackPanel
$collapsedStack.Orientation = [System.Windows.Controls.Orientation]::Horizontal
$collapsedStack.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$collapsedPanel.Child = $collapsedStack
$pillLogo = New-Object System.Windows.Controls.Border
$pillLogo.Width = 26
$pillLogo.Height = 26
$pillLogo.CornerRadius = [System.Windows.CornerRadius]::new(9)
$pillLogo.Background = Get-Brush '#2C63A0FF'
$pillLogo.Margin = [System.Windows.Thickness]::new(0, 0, 7, 0)
$pillLogoText = New-Text '…' 16 'Bold' '#C8DCFF'
$pillLogoText.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
$pillLogoText.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$pillLogoText.Margin = [System.Windows.Thickness]::new(0, 0, 0, 4)
$pillLogoText.TextWrapping = [System.Windows.TextWrapping]::NoWrap
$pillLogo.Child = $pillLogoText
[void]$collapsedStack.Children.Add($pillLogo)
$collapsedDot = New-Object System.Windows.Shapes.Ellipse
$collapsedDot.Width = 7
$collapsedDot.Height = 7
$collapsedDot.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$collapsedDot.Margin = [System.Windows.Thickness]::new(0, 0, 6, 0)
[void]$collapsedStack.Children.Add($collapsedDot)
$collapsedStatus = New-Text '正在做' 11.5 'SemiBold' '#7FAEFF'
$collapsedStatus.TextWrapping = [System.Windows.TextWrapping]::NoWrap
$collapsedStatus.Margin = [System.Windows.Thickness]::new(0, 0, 7, 0)
[void]$collapsedStack.Children.Add($collapsedStatus)
$collapsedMessage = New-Text '' 12.5 'Normal' '#F0F3F9'
$collapsedMessage.TextWrapping = [System.Windows.TextWrapping]::NoWrap
$collapsedMessage.TextTrimming = [System.Windows.TextTrimming]::CharacterEllipsis
$collapsedMessage.MaxWidth = 174
[void]$collapsedStack.Children.Add($collapsedMessage)
$expandChevron = New-Text '›' 18 'Normal' '#B1BCCF'
$expandChevron.Margin = [System.Windows.Thickness]::new(7, 0, 0, 0)
$expandChevron.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
[void]$collapsedStack.Children.Add($expandChevron)

# ---------------------------------------------------------------------------
# "鲸鱼娘" peeks over the top-right edge of the frosted bubble. The character
# and her little tail are transparent PNGs in the same window: the tail shows
# from behind the glass right edge, her hands overlap the top border, and the
# reset / collapse buttons stay clear and clickable. Drag, collapse and reset
# therefore move character and bubble together as one unit.
# ---------------------------------------------------------------------------
$whaleStage = $null
$whaleTailImage = $null
$whaleBreath = $null
$whaleBob = $null
$whaleTilt = $null
$whaleTailRotate = $null
$whaleTailBob = $null
$whaleTapBubbleA = $null
$whaleTapBubbleB = $null
$whaleTapBubbleAShift = $null
$whaleTapBubbleBShift = $null
$whaleHit = $null
if ($script:whaleAvailable) {
$whaleCharTop = $script:whaleTopMargin + $script:whaleCharOverlap - $script:whaleCharHeight
$whaleTailTop = $script:whaleTopMargin + $script:whaleTailTopExpanded

$charBitmap = New-Object System.Windows.Media.Imaging.BitmapImage
$charBitmap.BeginInit()
$charBitmap.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
$charBitmap.UriSource = New-Object System.Uri((Join-Path $script:whaleAssetDir 'whale-girl-peek.png'))
$charBitmap.EndInit()
$charBitmap.Freeze()

$tailBitmap = New-Object System.Windows.Media.Imaging.BitmapImage
$tailBitmap.BeginInit()
$tailBitmap.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
$tailBitmap.UriSource = New-Object System.Uri((Join-Path $script:whaleAssetDir 'whale-girl-tail.png'))
$tailBitmap.EndInit()
$tailBitmap.Freeze()

$charShadow = New-Object System.Windows.Media.Effects.DropShadowEffect
$charShadow.BlurRadius = 15
$charShadow.ShadowDepth = 4
$charShadow.Direction = 270
$charShadow.Opacity = 0.42
$charShadow.Color = [System.Windows.Media.ColorConverter]::ConvertFromString('#071327')

$charImage = New-Object System.Windows.Controls.Image
$charImage.Source = $charBitmap
$charImage.Width = $script:whaleCharWidth
$charImage.Height = $script:whaleCharHeight
$charImage.Stretch = [System.Windows.Media.Stretch]::Uniform
$charImage.IsHitTestVisible = $false
$charImage.Effect = $charShadow
[System.Windows.Media.RenderOptions]::SetBitmapScalingMode($charImage, [System.Windows.Media.BitmapScalingMode]::HighQuality)

$whaleBreath = New-Object System.Windows.Media.ScaleTransform(1, 1)
$whaleBreath.CenterX = $script:whaleCharWidth / 2.0
$whaleBreath.CenterY = $script:whaleCharHeight
$whaleTilt = New-Object System.Windows.Media.RotateTransform
$whaleTilt.CenterX = $script:whaleCharWidth / 2.0
$whaleTilt.CenterY = $script:whaleCharHeight
$whaleTilt.Angle = 0
$whaleBob = New-Object System.Windows.Media.TranslateTransform
$whaleBob.X = 0
$whaleBob.Y = 0
$whaleStageTransforms = New-Object System.Windows.Media.TransformGroup
[void]$whaleStageTransforms.Children.Add($whaleBreath)
[void]$whaleStageTransforms.Children.Add($whaleTilt)
[void]$whaleStageTransforms.Children.Add($whaleBob)

$whaleStage = New-Object System.Windows.Controls.Canvas
$whaleStage.Width = $script:whaleCharWidth
$whaleStage.Height = $script:whaleCharHeight
$whaleStage.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
$whaleStage.VerticalAlignment = [System.Windows.VerticalAlignment]::Top
$whaleStage.Margin = [System.Windows.Thickness]::new(0, $whaleCharTop, $script:whaleCharRightMargin, 0)
$whaleStage.Background = $null
$whaleStage.ClipToBounds = $false
$whaleStage.RenderTransform = $whaleStageTransforms
[void]$whaleStage.Children.Add($charImage)

# Two tiny transparent bubbles for hover/click feedback.
$whaleTapBubbleAShift = New-Object System.Windows.Media.TranslateTransform
$whaleTapBubbleA = New-Object System.Windows.Shapes.Ellipse
$whaleTapBubbleA.Width = 6.4
$whaleTapBubbleA.Height = 6.4
$whaleTapBubbleA.Fill = Get-Brush '#26C9F2FF'
$whaleTapBubbleA.Stroke = Get-Brush '#B8D4F4FF'
$whaleTapBubbleA.StrokeThickness = 1.15
$whaleTapBubbleA.Opacity = 0
$whaleTapBubbleA.RenderTransform = $whaleTapBubbleAShift
[System.Windows.Controls.Canvas]::SetLeft($whaleTapBubbleA, 121.9)
[System.Windows.Controls.Canvas]::SetTop($whaleTapBubbleA, 23.9)
[void]$whaleStage.Children.Add($whaleTapBubbleA)
$whaleTapBubbleBShift = New-Object System.Windows.Media.TranslateTransform
$whaleTapBubbleB = New-Object System.Windows.Shapes.Ellipse
$whaleTapBubbleB.Width = 3.9
$whaleTapBubbleB.Height = 3.9
$whaleTapBubbleB.Fill = Get-Brush '#20C9F2FF'
$whaleTapBubbleB.Stroke = Get-Brush '#B0D4F4FF'
$whaleTapBubbleB.StrokeThickness = 1.0
$whaleTapBubbleB.Opacity = 0
$whaleTapBubbleB.RenderTransform = $whaleTapBubbleBShift
[System.Windows.Controls.Canvas]::SetLeft($whaleTapBubbleB, 132.1)
[System.Windows.Controls.Canvas]::SetTop($whaleTapBubbleB, 10.2)
[void]$whaleStage.Children.Add($whaleTapBubbleB)

# A transparent hit area over her head only: it never covers the bubble buttons.
$whaleHit = New-Object System.Windows.Controls.Border
$whaleHit.Width = 133
$whaleHit.Height = 109
$whaleHit.Background = [System.Windows.Media.Brushes]::Transparent
$whaleHit.Cursor = [System.Windows.Input.Cursors]::Hand
$whaleHit.ToolTip = '伴游在陪你 · 点一下，她会冒个小水泡'
[System.Windows.Controls.Canvas]::SetLeft($whaleHit, 6.8)
[System.Windows.Controls.Canvas]::SetTop($whaleHit, 0)
$whaleHit.Add_MouseEnter({
  $script:whaleHover = $true
  if ($null -ne $script:whaleClock) { $script:whaleHoverStart = $script:whaleClock.Elapsed.TotalSeconds }
})
$whaleHit.Add_MouseLeave({
  $script:whaleHover = $false
})
$whaleHit.Add_MouseLeftButtonDown({
  if ($null -ne $script:whaleClock) {
    $now = $script:whaleClock.Elapsed.TotalSeconds
    $script:whaleHover = $true
    $script:whaleHoverStart = $now
    $script:whaleTapStart = $now
    $script:whaleTapUntil = $now + 1.05
  }
})
[void]$whaleStage.Children.Add($whaleHit)

# Tail tip: 26 DIP peeks out beyond the right edge, the rest stays hidden
# behind the glass. It is anchored to the window's right edge, like the card.
$tailShadow = New-Object System.Windows.Media.Effects.DropShadowEffect
$tailShadow.BlurRadius = 9
$tailShadow.ShadowDepth = 2
$tailShadow.Direction = 270
$tailShadow.Opacity = 0.36
$tailShadow.Color = [System.Windows.Media.ColorConverter]::ConvertFromString('#071327')
$whaleTailImage = New-Object System.Windows.Controls.Image
$whaleTailImage.Source = $tailBitmap
$whaleTailImage.Width = $script:whaleTailWidth
$whaleTailImage.Height = $script:whaleTailHeight
$whaleTailImage.Stretch = [System.Windows.Media.Stretch]::Uniform
$whaleTailImage.IsHitTestVisible = $false
$whaleTailImage.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
$whaleTailImage.VerticalAlignment = [System.Windows.VerticalAlignment]::Top
$whaleTailImage.Margin = [System.Windows.Thickness]::new(0, $whaleTailTop, $script:whaleTailRightMargin, 0)
$whaleTailImage.Effect = $tailShadow
[System.Windows.Media.RenderOptions]::SetBitmapScalingMode($whaleTailImage, [System.Windows.Media.BitmapScalingMode]::HighQuality)
$whaleTailRotate = New-Object System.Windows.Media.RotateTransform
$whaleTailRotate.CenterX = 0
$whaleTailRotate.CenterY = $script:whaleTailHeight / 2.0
$whaleTailBob = New-Object System.Windows.Media.TranslateTransform
$whaleTailTransforms = New-Object System.Windows.Media.TransformGroup
[void]$whaleTailTransforms.Children.Add($whaleTailRotate)
[void]$whaleTailTransforms.Children.Add($whaleTailBob)
$whaleTailImage.RenderTransform = $whaleTailTransforms

# Z-order: tail behind glass -> card -> character and her hover feedback.
[void]$windowContent.Children.Insert(0, $whaleTailImage)
[void]$windowContent.Children.Add($whaleStage)
if (-not $script:showWhale) {
  $whaleStage.Visibility = [System.Windows.Visibility]::Collapsed
  $whaleTailImage.Visibility = [System.Windows.Visibility]::Collapsed
}
}

$script:ui = @{
  rootBorder = $rootBorder
  expandedPanel = $expanded
  collapsedPanel = $collapsedPanel
  offlineBorder = $offlineBorder
  statusDot = $statusDot
  statusLabel = $statusLabel
  statusChip = $statusChip
  permissionBorder = $permissionBorder
  permReason = $permReason
  permFeedback = $permFeedback
  allowBtn = $allowButton
  rejectBtn = $rejectButton
  feedScroller = $feedScroller
  feedPanel = $feedPanel
  usageBorder = $usageBorder
  usagePanel = $usagePanel
  discussionScroller = $discussionScroller
  discussionPanel = $discussionPanel
  discussionPending = $discussionPending
  inputBox = $inputBox
  inputBorder = $inputBorder
  placeholder = $placeholder
  sendBtn = $sendButton
  discussError = $discussError
  collapsedDot = $collapsedDot
  collapsedStatus = $collapsedStatus
  collapsedMessage = $collapsedMessage
  companionToggle = $companionToggle
  whaleStage = $whaleStage
  whaleBreath = $whaleBreath
  whaleBob = $whaleBob
  whaleTilt = $whaleTilt
  whaleTailImage = $whaleTailImage
  whaleTailRotate = $whaleTailRotate
  whaleTailBob = $whaleTailBob
  whaleTapBubbleA = $whaleTapBubbleA
  whaleTapBubbleB = $whaleTapBubbleB
  whaleTapBubbleAShift = $whaleTapBubbleAShift
  whaleTapBubbleBShift = $whaleTapBubbleBShift
  whaleHit = $whaleHit
}

$script:whaleClock = [System.Diagnostics.Stopwatch]::StartNew()
$script:whaleAnimLast = $script:whaleClock.Elapsed.TotalSeconds
$script:whaleTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:whaleTimer.Interval = [TimeSpan]::FromMilliseconds(33)
$script:whaleTimer.Add_Tick({ try { Update-WhaleFrame } catch {} })

if ($script:collapsed) {
  Set-Collapsed $true $false
} else {
  Set-Collapsed $false $false
}

$window.Add_Closed({
  try {
    $stored = Get-Content -LiteralPath $script:pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    if ([string]$stored -eq [string]$PID) { Remove-Item -LiteralPath $script:pidFile -Force -ErrorAction SilentlyContinue }
  } catch {}
  try { [System.Windows.Threading.Dispatcher]::CurrentDispatcher.BeginInvokeShutdown([System.Windows.Threading.DispatcherPriority]::Normal) } catch {}
})

$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(150)
$timer.Add_Tick({ try { Invoke-OverlayTick } catch {} })
$timer.Start()

try {
  # The first tick starts the asynchronous state poll; it hides the window
  # when there is no active task and otherwise positions it on a corner.
  [System.Windows.Threading.Dispatcher]::Run()
} catch {
  try { [IO.File]::AppendAllText((Join-Path $env:TEMP 'dsh-computer-bubble-overlay-error.log'), $_.Exception.ToString() + "`n", [Text.Encoding]::UTF8) } catch {}
} finally {
  try { $timer.Stop() } catch {}
  try { if ($null -ne $script:whaleTimer) { $script:whaleTimer.Stop() } } catch {}
  try { $script:httpState.Dispose() } catch {}
  try { $script:httpAction.Dispose() } catch {}
  try {
    $stored = Get-Content -LiteralPath $script:pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
    if ([string]$stored -eq [string]$PID) { Remove-Item -LiteralPath $script:pidFile -Force -ErrorAction SilentlyContinue }
  } catch {}
}
