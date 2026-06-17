import { GoogleGenAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';

// 1. Core initializations using system variables
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  
  const { message, history, tenantId, customerEmail, customerName } = req.body;

  try {
    // 2. Define the exact tools matrix we verified in AI Studio
    const tools = [{
      functionDeclarations: [
        {
          name: 'get_pricing_catalog',
          description: 'Fetches the inventory, service list, and raw item costs for the active business tenant.',
          parameters: { type: 'OBJECT', properties: {} }
        },
        {
          name: 'generate_final_proposal',
          description: 'Saves the completed, structured calculation data into the Supabase database.',
          parameters: {
            type: 'OBJECT',
            properties: {
              customer_name: { type: 'STRING' },
              customer_email: { type: 'STRING' },
              line_items: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    item_name: { type: 'STRING' },
                    quantity: { type: 'NUMBER' },
                    calculated_cost: { type: 'NUMBER' }
                  },
                  required: ['item_name', 'quantity', 'calculated_cost']
                }
              },
              total_amount: { type: 'NUMBER' }
            },
            required: ['customer_name', 'customer_email', 'line_items', 'total_amount']
          }
        }
      ]
    }];

    // 3. Mount the model with your exact System Master Instructions
    const model = ai.getGenerativeModel({ 
      model: "gemini-1.5-flash",
      systemInstruction: `You are the "OmniQuote AI" multi-tenant agent. Your job is to act as an automated sales assistant for the business currently hosting you.
      OPERATIONAL FLOW:
      1. You must immediately call the function 'get_pricing_catalog' to understand what business you are representing, what items they sell, and how much they cost.
      2. Chat with the user politely. Ask them what services they need or how many guests they have.
      3. Calculate the costs strictly using the pricing catalog. Never make up prices.
      4. Show the user the itemized breakdown. When they confirm, call the function 'generate_final_proposal' to save it.`,
      tools: tools
    });

    // 4. Start the stateful chat stream session
    const chat = model.startChat({ history: history });
    let result = await chat.sendMessage(message);
    let responseFunctionCalls = result.response.functionCalls;

    // 5. AUTOMATION HANDSHAKE: This executes what you just saw manually!
    if (responseFunctionCalls) {
      const call = responseFunctionCalls[0];

      // If the agent outputs 'get_pricing_catalog', our code automatically answers it!
      if (call.name === 'get_pricing_catalog') {
        const { data: items } = await supabase
          .from('pricing_items')
          .select('*')
          .eq('tenant_id', tenantId); // Strictly keeps data isolated to this specific client!

        // Pass the database rows straight back into that "Enter a function response" area automatically
        result = await chat.sendMessage([{ functionResponse: { name: 'get_pricing_catalog', response: { items } } }]);
        return res.status(200).json({ text: result.response.text(), type: 'conversation' });
      }

      // If user confirms, the agent builds the invoice JSON and saves it to your table
      if (call.name === 'generate_final_proposal') {
        const proposalData = call.args;

        const { data } = await supabase
          .from('proposals')
          .insert({
            tenant_id: tenantId,
            customer_name: customerName,
            customer_email: customerEmail,
            event_details: {},
            line_items: proposalData.line_items,
            total_amount: proposalData.total_amount,
            status: 'draft'
          })
          .select()
          .single();

        return res.status(200).json({ data, type: 'proposal_created' });
      }
    }

    // Standard talk back
    return res.status(200).json({ text: result.response.text(), type: 'conversation' });

  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
