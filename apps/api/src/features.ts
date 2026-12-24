import { AiController } from './ai/ai.controller.js';
import { AiSettingsService } from './ai/ai-settings.service.js';
import { AiService } from './ai/ai.service.js';
import { AiRunsService } from './ai/runs.service.js';
import { AutomationController } from './automation/automation.controller.js';
import { AutomationService } from './automation/automation.service.js';
import { PipelineService } from './automation/pipeline.service.js';
import { SlaService } from './automation/sla.service.js';
import { AssignmentService } from './automation/assignment.service.js';
import { MaintenanceService } from './maintenance/maintenance.service.js';
import { HealthService } from './maintenance/health.service.js';
import { HealthController } from './maintenance/health.controller.js';
import { MetricsController } from './maintenance/metrics.controller.js';
import { CommerceController } from './commerce/commerce.controller.js';
import { CommerceService } from './commerce/commerce.service.js';
import { EmailController } from './email/email.controller.js';
import { EmailService } from './email/email.service.js';
import { KnowledgeController } from './knowledge/knowledge.controller.js';
import { KnowledgeService } from './knowledge/knowledge.service.js';
import { WebhooksController } from './webhooks/webhooks.controller.js';
import { WebhooksService } from './webhooks/webhooks.service.js';
import { CsatController } from './csat/csat.controller.js';
import { CsatService } from './csat/csat.service.js';
import { ReportsController } from './reports/reports.controller.js';
import { ReportsService } from './reports/reports.service.js';
import { ImportsController } from './imports/imports.controller.js';
import { ImportsService } from './imports/imports.service.js';
import { NotifyService } from './notifications/notify.service.js';
import { WidgetController } from './widget/widget.controller.js';
import { WidgetService } from './widget/widget.service.js';
import { WidgetHelpController } from './widget/widget-help.controller.js';
import { HelpCenterController } from './help/help.controller.js';
import { HelpCenterService } from './help/help.service.js';
import { AttributesController, AttributeValuesController } from './attributes/attributes.controller.js';
import { AttributesService } from './attributes/attributes.service.js';
import { QuotationsService } from './commerce/quotations.service.js';
import { ShipmentsController } from './commerce/shipments.controller.js';
import { ShipmentService } from './commerce/shipments.js';
import { CopilotController } from './copilot/copilot.controller.js';
import { CopilotService } from './copilot/copilot.service.js';
import { LiveReportService } from './reports/live.js';

export const FEATURE_MODULES: any[] = [];
export const FEATURE_CONTROLLERS: any[] = [EmailController, CommerceController, AiController, KnowledgeController, AutomationController, WidgetController, WebhooksController, CsatController, ReportsController, ImportsController, HealthController, MetricsController, WidgetHelpController, HelpCenterController, AttributesController, AttributeValuesController, ShipmentsController, CopilotController];
export const FEATURE_PROVIDERS: any[] = [
  EmailService,
  CommerceService,
  QuotationsService,
  ShipmentService,
  CopilotService,
  LiveReportService,
  AiSettingsService,
  AiRunsService,
  AiService,
  KnowledgeService,
  AutomationService,
  PipelineService,
  SlaService,
  AssignmentService,
  MaintenanceService,
  HealthService,
  WidgetService,
  WebhooksService,
  CsatService,
  ReportsService,
  ImportsService,
  NotifyService,
  HelpCenterService,
  AttributesService,
];
